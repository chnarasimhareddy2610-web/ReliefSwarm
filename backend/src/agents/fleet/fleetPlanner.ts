import type { PriorityBand, RouteLeg, Stop, Trip, UnmetLine, Vehicle } from '../../domain/logistics.ts';
import { loadOf, requireProduct } from '../../logistics/catalog.ts';
import type { LogisticsStore } from '../../logistics/store.ts';
import type { RoutingAgent } from '../routing/routingAgent.ts';
import type { Allocation } from '../supplier/sourcing.ts';
import { greedyBaseline, routeLoad, type CvrpSolution, type Load } from './cvrp.ts';
import type { CvrpSolver } from './solvers.ts';

/** Minutes spent unloading at each drop. */
export const SERVICE_TIME_S = 10 * 60;
/** Extra cost for sending a flood-capable truck on a dry route (keeps it free for flooded areas). */
const SCARCE_VEHICLE_PENALTY_S = 15 * 60;

export interface RequestRank {
  score: number;
  band: PriorityBand;
  deadline: string;
}

type AccessClass = 'cold' | 'flood' | 'standard';

/** Goods for one facility from one supplier that travel together. */
interface Shipment {
  id: number;
  supplier_id: string;
  supplier_node: string;
  facility_id: string;
  items: { item_id: string; quantity: number; request_id: string }[];
  load: Load;
  access: AccessClass;
  score: number;
  band: PriorityBand;
  deadline: string;
}

interface PlannedRoute {
  supplier_id: string;
  supplier_node: string;
  access: AccessClass;
  shipments: Shipment[];
  load: Load;
  score: number;
  band: PriorityBand;
  deadline: string;
}

export interface Contention {
  winner_trip_id: string;
  vehicle_id: string;
  winner_facility_ids: string[];
  loser_facility_ids: string[];
  detail: string;
}

export interface FleetPlan {
  trips: Trip[];
  unmet: UnmetLine[];
  contention: Contention[];
  solver: { name: CvrpSolution['solver']; status: CvrpSolution['status']; runtime_ms: number; objective: number; baseline: number; note: string | null };
}

const HIGH_PRIORITY: ReadonlySet<PriorityBand> = new Set(['P1', 'P2']);

/**
 * Agent 5's planning step: turns sourced allocations into vehicle trips.
 *
 * 1. Allocations become shipments (supplier × facility × access class:
 *    refrigerated, flood-only or standard). Shipments too big for any
 *    vehicle are cut into vehicle-sized pieces.
 * 2. For every supplier and class, a CVRP is solved on road drive times
 *    (OR-Tools or Clarke–Wright savings + 2-opt).
 * 3. Routes are given to real vehicles, highest priority first: the
 *    compatible vehicle with the shortest drive to the pickup wins. A route
 *    too big for the vehicles left is re-solved at their capacity.
 *    High-clearance trucks are held back while flood-only routes wait.
 */
export async function planFleet(input: {
  store: LogisticsStore;
  allocations: Allocation[];
  ranks: Map<string, RequestRank>;
  routing: RoutingAgent;
  solver: CvrpSolver;
  now: Date;
  nextTripId: () => string;
  planId: string;
}): Promise<FleetPlan> {
  const { store, routing } = input;
  const unmet: UnmetLine[] = [];
  const standardTime = routing.travelTime(store, false);
  const floodTime = routing.travelTime(store, true);
  const free = [...store.vehicles.values()].filter((v) => v.status === 'available').sort((a, b) => a.vehicle_id.localeCompare(b.vehicle_id));
  const compatible = (v: Vehicle, access: AccessClass) =>
    access === 'cold' ? v.cold_chain : access === 'flood' ? v.flood_capable && !v.cold_chain : !v.cold_chain;

  // 1. Shipments.
  const shipments: Shipment[] = [];
  const groups = new Map<string, Allocation[]>();
  for (const a of input.allocations) {
    const key = `${a.supplier_id}|${a.facility_id}|${a.cold_chain ? 'cold' : 'dry'}`;
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  for (const list of groups.values()) {
    const first = list[0] as Allocation;
    const supplier = store.suppliers.get(first.supplier_id);
    if (!supplier) continue;
    const ranks = list.map((a) => input.ranks.get(a.request_id)).filter((r): r is RequestRank => r !== undefined);
    const best = ranks.reduce<RequestRank | null>((b, r) => (!b || r.score > b.score ? r : b), null) ?? {
      score: 0,
      band: 'P4' as PriorityBand,
      deadline: input.now.toISOString(),
    };
    const dryReach = standardTime(supplier.node_id, first.facility_id) !== null;
    const wetReach = floodTime(supplier.node_id, first.facility_id) !== null;
    const cold = first.cold_chain;
    const fail = (reason: UnmetLine['reason'], detail: string) =>
      list.forEach((a) => unmet.push({ request_id: a.request_id, facility_id: a.facility_id, item_id: a.item_id, quantity: a.quantity, reason, detail }));
    if (!wetReach) {
      fail('no_route', `No open road from ${supplier.name}, even for high-clearance trucks.`);
      continue;
    }
    if (!dryReach && cold) {
      fail('no_vehicle', 'Only flooded roads lead here, and no refrigerated vehicle can drive through flood water.');
      continue;
    }
    const access: AccessClass = cold ? 'cold' : dryReach ? 'standard' : 'flood';
    const items = list.map((a) => ({ item_id: a.item_id, quantity: a.quantity, request_id: a.request_id }));
    const largest = free
      .filter((v) => compatible(v, access))
      .reduce<Load | null>((m, v) => (!m || v.capacity_kg > m.kg ? { kg: v.capacity_kg, l: v.capacity_l } : m), null);
    if (!largest) {
      fail(
        'no_vehicle',
        access === 'cold'
          ? 'No refrigerated vehicle is available.'
          : access === 'flood'
            ? 'Only flooded roads lead here and no high-clearance truck is free.'
            : 'No vehicle is available.',
      );
      continue;
    }
    for (const piece of cutToFit(items, largest)) {
      const l = loadOf(piece);
      shipments.push({
        id: shipments.length + 1,
        supplier_id: supplier.supplier_id,
        supplier_node: supplier.node_id,
        facility_id: first.facility_id,
        items: piece,
        load: { kg: l.weight_kg, l: l.volume_l },
        access,
        score: best.score,
        band: best.band,
        deadline: best.deadline,
      });
    }
  }

  // 2. CVRP per supplier × access class.
  let objective = 0;
  let baseline = 0;
  let runtime = 0;
  const solverNames = new Set<CvrpSolution['solver']>();
  const notes = new Set<string>();
  let anyFallback = false;
  const queue: PlannedRoute[] = [];
  const byGroup = new Map<string, Shipment[]>();
  for (const s of shipments) byGroup.set(`${s.supplier_id}|${s.access}`, [...(byGroup.get(`${s.supplier_id}|${s.access}`) ?? []), s]);

  const solveGroup = async (group: Shipment[], capacity: Load): Promise<PlannedRoute[]> => {
    const first = group[0] as Shipment;
    const time = first.access === 'flood' ? floodTime : standardTime;
    const nodes = [first.supplier_node, ...group.map((s) => s.facility_id)];
    const matrix = nodes.map((a) => nodes.map((b) => (a === b ? 0 : (time(a, b) ?? 1e7))));
    const problem = { matrix, demands: [{ kg: 0, l: 0 }, ...group.map((s) => s.load)], capacity };
    const solution = await input.solver.solve(problem);
    const greedy = greedyBaseline(problem);
    objective += solution.cost;
    baseline += greedy.cost;
    runtime += solution.runtime_ms;
    solverNames.add(solution.solver);
    if (solution.note) notes.add(solution.note);
    if (solution.status === 'fallback') anyFallback = true;
    return solution.routes.map((r) => toPlanned(r.map((i) => group[i - 1] as Shipment)));
  };

  // Groups are independent problems: solve them side by side (each OR-Tools call is its own process).
  const solved = await Promise.all(
    [...byGroup.values()].map((group) => {
      const access = (group[0] as Shipment).access;
      const capacity = free
        .filter((v) => compatible(v, access))
        .reduce((m, v) => (v.capacity_kg > m.kg ? { kg: v.capacity_kg, l: v.capacity_l } : m), { kg: 0, l: 0 });
      return solveGroup(group, capacity);
    }),
  );
  for (const routes of solved) queue.push(...routes);

  // 3. Assign routes to vehicles, highest priority first.
  const trips: Trip[] = [];
  const contention: Contention[] = [];
  const lastVehicleWinner = new Map<AccessClass, { trip: Trip; route: PlannedRoute }>();
  const byPriority = (a: PlannedRoute, b: PlannedRoute) => b.score - a.score || a.deadline.localeCompare(b.deadline);
  queue.sort(byPriority);
  while (queue.length > 0) {
    const route = queue.shift() as PlannedRoute;
    // High-clearance trucks are the only way into flooded areas: keep enough of them back for the flood-only routes still waiting.
    const floodWaiting = queue.filter((r) => r.access === 'flood').length;
    const floodFree = free.filter((v) => v.flood_capable && !v.cold_chain).length;
    const candidates = free.filter((v) => compatible(v, route.access) && !(route.access === 'standard' && v.flood_capable && floodFree <= floodWaiting));
    if (candidates.length === 0) {
      const winner = lastVehicleWinner.get(route.access);
      for (const s of route.shipments) {
        for (const item of s.items) {
          unmet.push({
            request_id: item.request_id,
            facility_id: s.facility_id,
            item_id: item.item_id,
            quantity: item.quantity,
            reason: 'no_vehicle',
            detail: 'Every suitable vehicle is already assigned.',
          });
        }
      }
      if (winner && HIGH_PRIORITY.has(route.band) && HIGH_PRIORITY.has(winner.route.band)) {
        const existing = contention.find((c) => c.winner_trip_id === winner.trip.trip_id);
        const losers = [...new Set(route.shipments.map((s) => s.facility_id))];
        if (existing) existing.loser_facility_ids = [...new Set([...existing.loser_facility_ids, ...losers])];
        else
          contention.push({
            winner_trip_id: winner.trip.trip_id,
            vehicle_id: winner.trip.vehicle_id,
            winner_facility_ids: [...new Set(winner.route.shipments.map((s) => s.facility_id))],
            loser_facility_ids: losers,
            detail: `The last ${route.access === 'cold' ? 'refrigerated ' : route.access === 'flood' ? 'high-clearance ' : ''}vehicle went to the higher-ranked route (score ${winner.route.score} vs ${route.score}).`,
          });
      }
      continue;
    }
    const fitting = candidates.filter((v) => v.capacity_kg >= route.load.kg - 1e-9 && v.capacity_l >= route.load.l - 1e-9);
    if (fitting.length === 0) {
      // Too big for what is left: re-solve this route's shipments at the largest remaining capacity.
      const biggest = candidates.reduce((m, v) => (v.capacity_kg > m.capacity_kg ? v : m));
      const cap = { kg: biggest.capacity_kg, l: biggest.capacity_l };
      const pieces = route.shipments.flatMap((s) => cutToFit(s.items, cap).map((items) => ({ ...s, items, load: toLoad(items) })));
      queue.push(...(await solveGroup(pieces, cap)));
      queue.sort(byPriority);
      continue;
    }
    const deadhead = (v: Vehicle) => (v.flood_capable ? floodTime : standardTime)(v.node_id, route.supplier_node);
    const scored = fitting
      .map((v) => ({ v, reach: deadhead(v) }))
      .filter((c): c is { v: Vehicle; reach: number } => c.reach !== null)
      .map((c) => ({
        ...c,
        cost: c.reach + (route.access === 'standard' && c.v.flood_capable ? SCARCE_VEHICLE_PENALTY_S : 0) + (c.v.capacity_kg - route.load.kg) / 100,
      }))
      .sort((a, b) => a.cost - b.cost || a.v.vehicle_id.localeCompare(b.v.vehicle_id));
    const pick = scored[0];
    if (!pick) {
      for (const s of route.shipments)
        for (const item of s.items)
          unmet.push({
            request_id: item.request_id,
            facility_id: s.facility_id,
            item_id: item.item_id,
            quantity: item.quantity,
            reason: 'no_vehicle',
            detail: 'No suitable vehicle can reach the pickup point.',
          });
      continue;
    }
    const trip = buildTrip({
      store,
      routing,
      route,
      vehicle: pick.v,
      now: input.now,
      tripId: input.nextTripId(),
      planId: input.planId,
      pickupWait: Math.max(pick.reach, (store.suppliers.get(route.supplier_id)?.lead_time_min ?? 0) * 60),
    });
    if (!trip) {
      for (const s of route.shipments)
        for (const item of s.items)
          unmet.push({
            request_id: item.request_id,
            facility_id: s.facility_id,
            item_id: item.item_id,
            quantity: item.quantity,
            reason: 'no_route',
            detail: 'The road closed while planning.',
          });
      continue;
    }
    free.splice(free.indexOf(pick.v), 1);
    trips.push(trip);
    if (!free.some((v) => compatible(v, route.access))) lastVehicleWinner.set(route.access, { trip, route });
  }

  const name: CvrpSolution['solver'] = solverNames.has('or-tools') ? 'or-tools' : solverNames.size ? 'savings-2opt' : 'savings-2opt';
  return {
    trips,
    unmet,
    contention,
    solver: {
      name,
      status: anyFallback ? 'fallback' : 'feasible',
      runtime_ms: Math.round(runtime * 10) / 10,
      objective: Math.round(objective),
      baseline: Math.round(baseline),
      note: [...notes][0] ?? null,
    },
  };
}

function toPlanned(shipments: Shipment[]): PlannedRoute {
  const first = shipments[0] as Shipment;
  const top = shipments.reduce((b, s) => (s.score > b.score ? s : b), first);
  return {
    supplier_id: first.supplier_id,
    supplier_node: first.supplier_node,
    access: first.access,
    shipments,
    load: routeLoad(
      [{ kg: 0, l: 0 }, ...shipments.map((s) => s.load)],
      shipments.map((_, i) => i + 1),
    ),
    score: top.score,
    band: top.band,
    deadline: shipments.reduce((d, s) => (s.deadline < d ? s.deadline : d), first.deadline),
  };
}

function toLoad(items: { item_id: string; quantity: number }[]): Load {
  const l = loadOf(items);
  return { kg: l.weight_kg, l: l.volume_l };
}

/**
 * Cuts a list of items into pieces that each fit `cap`, splitting a single
 * item's quantity when one line alone is bigger than a vehicle.
 */
export function cutToFit<T extends { item_id: string; quantity: number }>(items: T[], cap: Load): T[][] {
  const pieces: T[][] = [];
  let current: T[] = [];
  let load: Load = { kg: 0, l: 0 };
  const queue = items.map((i) => ({ ...i }));
  while (queue.length > 0) {
    const item = queue.shift() as T;
    const p = requireProduct(item.item_id);
    const roomUnits = Math.floor(Math.min((cap.kg - load.kg) / p.unit_weight_kg, (cap.l - load.l) / p.unit_volume_l) + 1e-9);
    if (roomUnits >= item.quantity) {
      current.push(item);
      load = { kg: load.kg + item.quantity * p.unit_weight_kg, l: load.l + item.quantity * p.unit_volume_l };
      continue;
    }
    if (roomUnits > 0) {
      current.push({ ...item, quantity: roomUnits });
      queue.unshift({ ...item, quantity: item.quantity - roomUnits });
    } else if (current.length === 0) {
      throw new Error(`One unit of ${item.item_id} does not fit the vehicle`);
    } else {
      queue.unshift(item);
    }
    pieces.push(current);
    current = [];
    load = { kg: 0, l: 0 };
  }
  if (current.length > 0) pieces.push(current);
  return pieces;
}

function buildTrip(args: {
  store: LogisticsStore;
  routing: RoutingAgent;
  route: PlannedRoute;
  vehicle: Vehicle;
  now: Date;
  tripId: string;
  planId: string;
  pickupWait: number;
}): Trip | null {
  const { store, routing, route, vehicle, now } = args;
  const iso = now.toISOString();
  const legs: RouteLeg[] = [];
  const stops: Stop[] = [];
  let stopSeq = 0;
  const stopId = () => `${args.tripId}-S${++stopSeq}`;

  const supplier = store.suppliers.get(route.supplier_id);
  if (!supplier) return null;
  if (vehicle.node_id !== route.supplier_node) {
    const leg = routing.leg(store, vehicle.node_id, route.supplier_node, vehicle.flood_capable);
    if (!leg) return null;
    legs.push(leg);
  }
  let clock = now.getTime() + args.pickupWait * 1000;
  stops.push({
    stop_id: stopId(),
    kind: 'pickup',
    node_id: route.supplier_node,
    site_id: supplier.site_id,
    ref_id: supplier.supplier_id,
    items: route.shipments.flatMap((s) => s.items.map((i) => ({ ...i, supplier_id: supplier.supplier_id }))),
    status: 'pending',
    eta: new Date(clock).toISOString(),
    completed_at: null,
  });

  // Consecutive pieces for the same facility become one drop.
  const drops: { facility_id: string; items: Stop['items'] }[] = [];
  for (const s of route.shipments) {
    const items = s.items.map((i) => ({ ...i, supplier_id: supplier.supplier_id }));
    const last = drops.at(-1);
    if (last && last.facility_id === s.facility_id) last.items.push(...items);
    else drops.push({ facility_id: s.facility_id, items });
  }
  let at = route.supplier_node;
  for (const drop of drops) {
    const leg = routing.leg(store, at, drop.facility_id, vehicle.flood_capable);
    if (!leg) return null;
    legs.push(leg);
    clock += leg.duration_s * 1000;
    stops.push({
      stop_id: stopId(),
      kind: 'drop',
      node_id: drop.facility_id,
      site_id: drop.facility_id,
      ref_id: drop.items[0]?.request_id ?? '',
      items: mergeItems(drop.items),
      status: 'pending',
      eta: new Date(clock).toISOString(),
      completed_at: null,
    });
    clock += SERVICE_TIME_S * 1000;
    at = drop.facility_id;
  }

  const load = loadOf(route.shipments.flatMap((s) => s.items));
  return {
    trip_id: args.tripId,
    plan_id: args.planId,
    vehicle_id: vehicle.vehicle_id,
    stops,
    legs,
    status: 'proposed',
    load_kg: Math.round(load.weight_kg * 10) / 10,
    load_l: Math.round(load.volume_l * 10) / 10,
    cold_chain: load.cold_chain,
    distance_m: legs.reduce((s, l) => s + l.distance_m, 0),
    duration_s: Math.round((clock - now.getTime()) / 1000),
    max_risk: legs.reduce((m, l) => Math.max(m, l.max_risk), 0),
    approval: { required: false, reasons: [], decided_by: null, decided_at: null, decision: null },
    created_at: iso,
    dispatched_at: null,
    completed_at: null,
    progress_s: 0,
    reroutes: 0,
    notes: [],
  };
}

function mergeItems(items: Stop['items']): Stop['items'] {
  const out = new Map<string, Stop['items'][number]>();
  for (const i of items) {
    const key = `${i.request_id}|${i.item_id}|${i.supplier_id}`;
    const prev = out.get(key);
    out.set(key, prev ? { ...prev, quantity: prev.quantity + i.quantity } : { ...i });
  }
  return [...out.values()];
}
