import type { AgentLog } from '../../core/agentLog.ts';
import { DomainError } from '../../core/errors.ts';
import type { EventBus } from '../../core/eventBus.ts';
import { createEvent } from '../../core/events.ts';
import type { RouteLeg, Trip, Vehicle } from '../../domain/logistics.ts';
import type { LogisticsStore } from '../../logistics/store.ts';
import type { RoutingAgent } from '../routing/routingAgent.ts';
import type { Allocation } from '../supplier/sourcing.ts';
import { planFleet, SERVICE_TIME_S, type FleetPlan, type RequestRank } from './fleetPlanner.ts';
import type { CvrpSolver } from './solvers.ts';

export const FLEET_AGENT = 'fleet';

export class FleetError extends DomainError {}

/** A piece of a trip's timeline, in seconds since dispatch. */
export type Segment = { kind: 'drive'; leg: number; start: number; end: number } | { kind: 'stop'; stop: number; start: number; end: number };

/**
 * Agent 5 — Fleet. Knows where every vehicle is, what it can carry and
 * whether it is free; turns sourced goods into vehicle trips (CVRP); moves
 * vehicles along their routes (simulated GPS); and handles breakdowns.
 */
export class FleetAgent {
  readonly #bus: EventBus;
  readonly #log: AgentLog;
  readonly #solver: CvrpSolver;
  readonly #now: () => Date;

  constructor(options: { bus: EventBus; log: AgentLog; solver: CvrpSolver; now?: () => Date }) {
    this.#bus = options.bus;
    this.#log = options.log;
    this.#solver = options.solver;
    this.#now = options.now ?? (() => new Date());
  }

  get solverName(): string {
    return this.#solver.name;
  }

  async plan(
    store: LogisticsStore,
    routing: RoutingAgent,
    allocations: Allocation[],
    ranks: Map<string, RequestRank>,
    planId: string,
    trigger: string,
  ): Promise<FleetPlan> {
    const started = performance.now();
    const startedAt = this.#now();
    try {
      if (allocations.length === 0)
        return planFleet({ store, allocations, ranks, routing, solver: this.#solver, now: startedAt, nextTripId: () => store.nextId('TRP'), planId });
      const plan = await planFleet({ store, allocations, ranks, routing, solver: this.#solver, now: startedAt, nextTripId: () => store.nextId('TRP'), planId });
      const saving = plan.solver.baseline > 0 ? Math.round((1 - plan.solver.objective / plan.solver.baseline) * 100) : 0;
      this.#log.record({
        run_id: crypto.randomUUID(),
        agent: FLEET_AGENT,
        trigger,
        correlation_id: planId,
        started_at: startedAt.toISOString(),
        duration_ms: Math.round((performance.now() - started) * 10) / 10,
        status: plan.unmet.some((u) => u.reason === 'no_vehicle') ? 'partial' : 'ok',
        summary:
          plan.trips.length === 0
            ? plan.unmet.some((u) => u.reason === 'no_vehicle')
              ? `No suitable vehicle free; ${plan.unmet.reduce((n, u) => n + u.quantity, 0).toLocaleString('en-IN')} units wait for the next one.`
              : 'No trips needed.'
            : `${plan.trips.length} trips on ${new Set(plan.trips.map((t) => t.vehicle_id)).size} vehicles (${plan.solver.name}); ${saving}% less driving than nearest-neighbour dispatch.`,
        facts: [
          `Route cost ${Math.round(plan.solver.objective / 60)} min vs ${Math.round(plan.solver.baseline / 60)} min greedy baseline; solved in ${plan.solver.runtime_ms} ms.`,
          ...(plan.solver.note ? [plan.solver.note] : []),
          ...plan.contention.map((c) => `Vehicle contention: ${c.detail}`),
        ],
        state_version: store.version,
      });
      this.#bus.publish(
        createEvent('fleet.assigned', {
          source: FLEET_AGENT,
          entity_id: planId,
          correlation_id: planId,
          payload: {
            trips: plan.trips.length,
            vehicles_used: plan.trips.length,
            solver: plan.solver.name,
            unassigned_drops: plan.unmet.filter((u) => u.reason === 'no_vehicle').length,
          },
          now: startedAt,
        }),
      );
      return plan;
    } catch (error) {
      this.#log.record({
        run_id: crypto.randomUUID(),
        agent: FLEET_AGENT,
        trigger,
        correlation_id: planId,
        started_at: startedAt.toISOString(),
        duration_ms: Math.round(performance.now() - started),
        status: 'failed',
        summary: error instanceof Error ? error.message : String(error),
        facts: [],
        state_version: store.version,
      });
      throw error;
    }
  }

  /** Drive and dwell segments of a trip. Pickup dwell covers the supplier's loading lead time. */
  timeline(store: LogisticsStore, trip: Trip): Segment[] {
    const segments: Segment[] = [];
    let t = 0;
    let leg = 0;
    const deadhead = trip.legs.length === trip.stops.length;
    let driven = 0;
    trip.stops.forEach((stop, i) => {
      if (i > 0 || deadhead) {
        const l = trip.legs[leg] as RouteLeg;
        segments.push({ kind: 'drive', leg, start: t, end: t + l.duration_s });
        t += l.duration_s;
        if (i === 0) driven = l.duration_s;
        leg++;
      }
      const lead = (store.suppliers.get(stop.ref_id)?.lead_time_min ?? 0) * 60;
      const dwell = stop.kind === 'pickup' ? Math.max(0, lead - driven) : SERVICE_TIME_S;
      segments.push({ kind: 'stop', stop: i, start: t, end: t + dwell });
      t += dwell;
    });
    return segments;
  }

  /**
   * Moves a dispatched trip forward by `seconds` of simulated time. Returns
   * the indices of stops the vehicle reached during this step (in order).
   */
  advance(store: LogisticsStore, trip: Trip, seconds: number): number[] {
    const vehicle = store.vehicles.get(trip.vehicle_id);
    if (!vehicle || vehicle.status === 'broken_down') return [];
    const segments = this.timeline(store, trip);
    const before = trip.progress_s;
    const total = segments.at(-1)?.end ?? 0;
    trip.progress_s = Math.min(total, before + Math.max(0, seconds));
    const reached = segments
      .filter(
        (s): s is Extract<Segment, { kind: 'stop' }> =>
          s.kind === 'stop' && s.start > before - 1e-9 && s.start <= trip.progress_s && trip.stops[s.stop]?.status === 'pending',
      )
      .map((s) => s.stop);
    this.#place(store, vehicle, trip, segments, before);
    return reached;
  }

  /** Whether the vehicle has finished the last stop's dwell. */
  finished(store: LogisticsStore, trip: Trip): boolean {
    const end = this.timeline(store, trip).at(-1)?.end ?? 0;
    return trip.progress_s >= end - 1e-9;
  }

  breakdown(store: LogisticsStore, vehicleId: string): Vehicle {
    const vehicle = store.vehicles.get(vehicleId);
    if (!vehicle) throw new FleetError(404, 'Vehicle not found.');
    if (vehicle.status === 'broken_down') throw new FleetError(409, `${vehicle.call_sign} is already reported broken down.`);
    const trip = vehicle.trip_id ? store.trips.get(vehicle.trip_id) : undefined;
    vehicle.status = 'broken_down';
    vehicle.updated_at = this.#now().toISOString();
    store.touch();
    const cargo = trip?.stops.some((s) => s.kind === 'pickup' && s.status === 'done') ?? false;
    this.#bus.publish(
      createEvent('vehicle.breakdown', {
        source: FLEET_AGENT,
        entity_id: vehicleId,
        correlation_id: trip?.trip_id ?? null,
        payload: { vehicle_id: vehicleId, trip_id: trip?.trip_id ?? null, cargo_on_board: cargo },
        now: this.#now(),
      }),
    );
    return vehicle;
  }

  repair(store: LogisticsStore, vehicleId: string): Vehicle {
    const vehicle = store.vehicles.get(vehicleId);
    if (!vehicle) throw new FleetError(404, 'Vehicle not found.');
    if (vehicle.status !== 'broken_down') throw new FleetError(409, `${vehicle.call_sign} is not broken down.`);
    vehicle.status = 'available';
    vehicle.trip_id = null;
    vehicle.updated_at = this.#now().toISOString();
    store.touch();
    this.#bus.publish(createEvent('vehicle.repaired', { source: FLEET_AGENT, entity_id: vehicleId, payload: { vehicle_id: vehicleId }, now: this.#now() }));
    return vehicle;
  }

  /** Puts the vehicle where the trip's progress says it is, and adds the distance driven. */
  #place(store: LogisticsStore, vehicle: Vehicle, trip: Trip, segments: Segment[], before: number): void {
    const p = trip.progress_s;
    const seg = segments.find((s) => p >= s.start && p < s.end) ?? segments.at(-1);
    if (!seg) return;
    if (seg.kind === 'stop') {
      const node = store.node(trip.stops[seg.stop]?.node_id ?? '');
      if (node) Object.assign(vehicle, { node_id: node.node_id, lat: node.lat, lng: node.lng });
    } else {
      const leg = trip.legs[seg.leg] as RouteLeg;
      const pos = positionOnLeg(store, leg, (p - seg.start) / Math.max(1, seg.end - seg.start));
      Object.assign(vehicle, pos);
    }
    vehicle.odometer_km = Math.round((vehicle.odometer_km + drivenKm(trip, segments, before, p)) * 10) / 10;
    vehicle.updated_at = this.#now().toISOString();
  }
}

/** Interpolated position `fraction` of the way along a leg, by planned edge times. */
export function positionOnLeg(store: LogisticsStore, leg: RouteLeg, fraction: number): { node_id: string; lat: number; lng: number } {
  const edges = leg.edge_ids.map((id) => store.edge(id)).filter((e) => e !== undefined);
  const first = store.node(leg.from_node);
  if (edges.length === 0 || !first) return { node_id: leg.from_node, lat: first?.lat ?? 0, lng: first?.lng ?? 0 };
  const total = edges.reduce((s, e) => s + e.travel_time_s, 0);
  let target = Math.min(1, Math.max(0, fraction)) * total;
  for (const e of edges) {
    if (target <= e.travel_time_s) {
      const a = store.node(e.from);
      const b = store.node(e.to);
      if (!a || !b) break;
      const f = e.travel_time_s > 0 ? target / e.travel_time_s : 1;
      return { node_id: f >= 1 ? b.node_id : a.node_id, lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
    }
    target -= e.travel_time_s;
  }
  const last = store.node(leg.to_node);
  return { node_id: leg.to_node, lat: last?.lat ?? first.lat, lng: last?.lng ?? first.lng };
}

/** Index into `leg.edge_ids` of the edge the vehicle is on at `progress`. */
export function edgeIndexAt(store: LogisticsStore, leg: RouteLeg, fraction: number): number {
  const edges = leg.edge_ids.map((id) => store.edge(id)?.travel_time_s ?? 0);
  const total = edges.reduce((s, v) => s + v, 0);
  let target = Math.min(1, Math.max(0, fraction)) * total;
  for (let i = 0; i < edges.length; i++) {
    if (target < (edges[i] as number)) return i;
    target -= edges[i] as number;
  }
  return edges.length;
}

function drivenKm(trip: Trip, segments: Segment[], from: number, to: number): number {
  let km = 0;
  for (const s of segments) {
    if (s.kind !== 'drive') continue;
    const overlap = Math.max(0, Math.min(to, s.end) - Math.max(from, s.start));
    const leg = trip.legs[s.leg] as RouteLeg;
    if (overlap > 0 && s.end > s.start) km += (leg.distance_m / 1000) * (overlap / (s.end - s.start));
  }
  return km;
}
