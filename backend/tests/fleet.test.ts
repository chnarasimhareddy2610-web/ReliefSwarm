import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { DemandAgent } from '../src/agents/demand/demandAgent.ts';
import { greedyBaseline, routeCost, routeLoad, savings2opt, twoOpt, type CvrpProblem } from '../src/agents/fleet/cvrp.ts';
import { FleetAgent, FleetError } from '../src/agents/fleet/fleetAgent.ts';
import { cutToFit, type RequestRank } from '../src/agents/fleet/fleetPlanner.ts';
import { BestOfSolver, PythonOrToolsSolver, SavingsSolver, type CvrpSolver } from '../src/agents/fleet/solvers.ts';
import { RoutingAgent } from '../src/agents/routing/routingAgent.ts';
import { SupplierAgent } from '../src/agents/supplier/supplierAgent.ts';
import { AgentLog } from '../src/core/agentLog.ts';
import { EventBus } from '../src/core/eventBus.ts';
import { silentLogger } from '../src/core/logger.ts';
import { createRandom } from '../src/lib/random.ts';
import { requireProduct } from '../src/logistics/catalog.ts';
import { buildScenario } from '../src/logistics/scenario.ts';
import { LogisticsStore } from '../src/logistics/store.ts';
import { parseReliefAidDataset } from '../src/regions/reliefAidDataset.ts';
import { createDefaultRegistry, DATASET_DIR } from '../src/regions/registry.ts';
import { NOW, fixedClock } from './helpers.ts';

const hyderabad = createDefaultRegistry().require('hyderabad');

function visitsEachOnce(routes: number[][], n: number) {
  const flat = routes.flat().sort((a, b) => a - b);
  assert.deepEqual(
    flat,
    Array.from({ length: n }, (_, i) => i + 1),
  );
}

function randomProblem(seed: number, n: number): CvrpProblem {
  const rand = createRandom(seed);
  const pts = Array.from({ length: n + 1 }, () => [rand() * 10_000, rand() * 10_000] as const);
  const matrix = pts.map((a) => pts.map((b) => Math.round(Math.hypot(a[0] - b[0], a[1] - b[1]))));
  const demands = [{ kg: 0, l: 0 }, ...Array.from({ length: n }, () => ({ kg: 50 + Math.round(rand() * 400), l: 100 + Math.round(rand() * 800) }))];
  return { matrix, demands, capacity: { kg: 1000, l: 2500 } };
}

describe('CVRP heuristics', () => {
  it('Clarke–Wright + 2-opt visits every stop once, respects capacity and beats nearest-neighbour', () => {
    let wins = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const p = randomProblem(seed, 18);
      const s = savings2opt(p);
      const g = greedyBaseline(p);
      visitsEachOnce(s.routes, 18);
      for (const r of s.routes) {
        const load = routeLoad(p.demands, r);
        assert.ok(load.kg <= p.capacity.kg && load.l <= p.capacity.l);
      }
      if (s.cost <= g.cost) wins++;
    }
    assert.ok(wins >= 17, `savings should beat greedy on almost every instance (won ${wins}/20)`);
  });

  it('2-opt never makes a route longer', () => {
    const p = randomProblem(99, 9);
    const route = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    assert.ok(routeCost(p.matrix, twoOpt(p.matrix, route)) <= routeCost(p.matrix, route));
  });

  it('honours a maximum tour length', () => {
    const p = { ...randomProblem(5, 10), maxRouteCost: 20_000 };
    for (const r of savings2opt(p).routes) assert.ok(r.length === 1 || routeCost(p.matrix, r) <= 20_000);
  });
});

describe('ReliefAid Kartal benchmark (real road distances)', () => {
  const raw = JSON.parse(readFileSync(join(DATASET_DIR, 'Kartal_A1.json'), 'utf8')) as unknown;
  const data = parseReliefAidDataset(raw);
  // Shelters whose demand exceeds one truck are served by split delivery: one extra node per truckload.
  const ids = Object.keys(data.Node_info)
    .map(Number)
    .sort((a, b) => a - b);
  const nodes: { id: number; demand: number }[] = [];
  for (const id of ids) {
    let left = id === 0 ? 0 : data.Node_info[String(id)]!.demand;
    do {
      nodes.push({ id, demand: Math.min(left, data.Vehicle_capacity) });
      left -= data.Vehicle_capacity;
    } while (left > 0);
  }
  const dist = (i: number, j: number) => (i === j ? 0 : (data.Shortest_distances?.[`(${i}, ${j})`] ?? Infinity));
  const matrix = nodes.map((a) => nodes.map((b) => dist(a.id, b.id)));
  const demands = nodes.map((n) => ({ kg: n.demand, l: 0 }));
  const problem: CvrpProblem = { matrix, demands, capacity: { kg: data.Vehicle_capacity, l: Infinity } };

  it('finds feasible routes for all 12 shelters with fewer metres than greedy dispatch', () => {
    const s = savings2opt(problem);
    const g = greedyBaseline(problem);
    visitsEachOnce(s.routes, nodes.length - 1);
    assert.ok(nodes.length > ids.length, 'at least one shelter needs a split delivery');
    const totalDemand = demands.reduce((sum, d) => sum + d.kg, 0);
    assert.ok(s.routes.length >= Math.ceil(totalDemand / data.Vehicle_capacity));
    for (const r of s.routes) assert.ok(routeLoad(demands, r).kg <= data.Vehicle_capacity);
    assert.ok(s.cost <= g.cost, `savings ${s.cost} m vs greedy ${g.cost} m`);
  });

  const python = join(import.meta.dirname, '..', '..', 'solver', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  it('OR-Tools (when installed) matches or improves on the heuristic', { skip: !existsSync(python) && 'solver/.venv not installed' }, async () => {
    const solver = new PythonOrToolsSolver({ python, script: join(import.meta.dirname, '..', '..', 'solver', 'cvrp_solver.py'), timeLimitS: 2 });
    assert.equal(await solver.available(), true);
    const scaled = problem;
    const exact = await solver.solve(scaled);
    visitsEachOnce(exact.routes, nodes.length - 1);
    assert.equal(exact.solver, 'or-tools');
    assert.ok(exact.cost <= savings2opt(scaled).cost * 1.001, `OR-Tools ${exact.cost} vs savings ${savings2opt(scaled).cost}`);
  });
});

describe('Solver fallback', () => {
  it('falls back to savings + 2-opt when OR-Tools fails', async () => {
    const broken: CvrpSolver = { name: 'or-tools', solve: async () => Promise.reject(new Error('python not found')) };
    const solver = new BestOfSolver({ primary: broken, logger: silentLogger });
    const result = await solver.solve(randomProblem(3, 6));
    assert.equal(result.solver, 'savings-2opt');
    assert.equal(result.status, 'fallback');
  });
});

describe('cutToFit', () => {
  it('splits loads larger than a vehicle into pieces that each fit, keeping every unit', () => {
    const cap = { kg: 900, l: 4500 };
    const pieces = cutToFit(
      [
        { item_id: 'P01', quantity: 2400, request_id: 'R' },
        { item_id: 'P08', quantity: 300, request_id: 'R' },
      ],
      cap,
    );
    assert.ok(pieces.length >= 3);
    for (const piece of pieces) {
      const kg = piece.reduce((s, i) => s + i.quantity * requireProduct(i.item_id).unit_weight_kg, 0);
      assert.ok(kg <= cap.kg + 1e-6);
    }
    const units = (id: string) =>
      pieces
        .flat()
        .filter((i) => i.item_id === id)
        .reduce((s, i) => s + i.quantity, 0);
    assert.equal(units('P01'), 2400);
    assert.equal(units('P08'), 300);
  });
});

function scenario() {
  const store = new LogisticsStore('hyderabad', buildScenario(hyderabad, 42, NOW));
  const bus = new EventBus({ logger: silentLogger });
  const events: string[] = [];
  bus.subscribe('*', (e) => void events.push(e.type));
  const log = new AgentLog();
  const demand = new DemandAgent({ bus, log, now: fixedClock });
  const supplier = new SupplierAgent({ bus, log, now: fixedClock });
  const routing = new RoutingAgent({ log, now: fixedClock });
  const fleet = new FleetAgent({ bus, log, solver: new SavingsSolver(), now: fixedClock });
  const plan = async () => {
    const ranked = demand.assess(store, hyderabad, () => ({ level: 'watch', score: 30 })).filter((r) => r.priority.outstanding_units > 0);
    const sourcing = supplier.source(store, ranked, routing.travelTime(store, true));
    const ranks = new Map<string, RequestRank>(
      ranked.map((r) => [r.request.request_id, { score: r.priority.score, band: r.priority.band, deadline: r.request.deadline }]),
    );
    return { sourcing, result: await fleet.plan(store, routing, sourcing.allocations, ranks, 'PLN-T', 'test') };
  };
  return { store, events, log, routing, fleet, plan };
}

describe('FleetAgent planning on the Hyderabad scenario', () => {
  it('builds capacity-feasible trips, cold goods only in refrigerated vans, and accounts for every unit', async () => {
    const { store, plan, events, log } = scenario();
    const { sourcing, result } = await plan();
    assert.ok(result.trips.length > 0);
    const used = new Set<string>();
    for (const trip of result.trips) {
      const v = store.vehicles.get(trip.vehicle_id)!;
      assert.ok(!used.has(v.vehicle_id), 'a vehicle gets one trip');
      used.add(v.vehicle_id);
      assert.ok(trip.load_kg <= v.capacity_kg + 1e-6 && trip.load_l <= v.capacity_l + 1e-6, `${trip.trip_id} overloaded`);
      if (trip.cold_chain) assert.ok(v.cold_chain, 'gap #3: cold chain needs a reefer');
      assert.equal(trip.stops[0]?.kind, 'pickup');
      assert.ok(trip.stops.slice(1).every((s) => s.kind === 'drop'));
      const legs = trip.legs;
      for (let i = 1; i < legs.length; i++) assert.equal(legs[i]!.from_node, legs[i - 1]!.to_node, 'legs connect');
      assert.equal(legs.at(-1)?.to_node, trip.stops.at(-1)?.node_id);
    }
    const sourced = sourcing.allocations.reduce((s, a) => s + a.quantity, 0);
    const onTrips = result.trips.flatMap((t) => t.stops.filter((s) => s.kind === 'drop').flatMap((s) => s.items)).reduce((s, i) => s + i.quantity, 0);
    const lost = result.unmet.reduce((s, u) => s + u.quantity, 0);
    assert.equal(onTrips + lost, sourced, 'every sourced unit is on a trip or reported unmet');
    assert.ok(result.solver.objective <= result.solver.baseline);
    assert.ok(events.includes('fleet.assigned'));
    assert.match(log.last('fleet')!.summary, /trips on/);
  });

  it('sends a high-clearance truck to a camp reachable only through flood water, and reports cold goods it cannot take', async () => {
    const { store, plan } = scenario();
    for (const e of store.network.edges) if (e.from === 'HYD-CMP-03' || e.to === 'HYD-CMP-03') e.flooded = true;
    store.network.graph_version++;
    const { result } = await plan();
    const toCamp = result.trips.filter((t) => t.stops.some((s) => s.site_id === 'HYD-CMP-03'));
    assert.ok(toCamp.length > 0);
    for (const t of toCamp) assert.ok(store.vehicles.get(t.vehicle_id)!.flood_capable);
    assert.ok(
      result.unmet.some((u) => u.facility_id === 'HYD-CMP-03' && u.item_id === 'P04' && u.reason === 'no_vehicle'),
      'vaccines need a reefer, which cannot wade',
    );
  });

  it('records contention when two high-priority routes compete for the last suitable vehicle (gap #4)', async () => {
    const { store, plan } = scenario();
    store.vehicles.get('V-RFR-02')!.status = 'offline';
    // A second cold request at a camp makes two priority routes need the one remaining reefer.
    store.requests.get('REQ-0004')!.lines.push({ item_id: 'P04', requested: 40, allocated: 0, delivered: 0, requeued: 0 });
    const { result } = await plan();
    assert.equal(result.contention.length, 1);
    assert.equal(store.vehicles.get(result.contention[0]!.vehicle_id)!.cold_chain, true);
    assert.ok(result.unmet.some((u) => u.reason === 'no_vehicle'));
  });
});

describe('FleetAgent movement and breakdowns', () => {
  it('moves a vehicle along its trip, reaching each stop once, and finishes', async () => {
    const { store, plan, fleet } = scenario();
    const { result } = await plan();
    const trip = result.trips[0]!;
    store.trips.set(trip.trip_id, trip);
    const vehicle = store.vehicles.get(trip.vehicle_id)!;
    const start = { lat: vehicle.lat, lng: vehicle.lng };
    const reached: number[] = [];
    for (let i = 0; i < 400 && !fleet.finished(store, trip); i++) reached.push(...fleet.advance(store, trip, 30));
    assert.deepEqual(
      reached,
      trip.stops.map((_, i) => i),
    );
    assert.ok(fleet.finished(store, trip));
    assert.notDeepEqual({ lat: vehicle.lat, lng: vehicle.lng }, start);
    assert.equal(vehicle.node_id, trip.stops.at(-1)!.node_id);
    assert.ok(vehicle.odometer_km > 0);
  });

  it('marks breakdowns and repairs, and rejects invalid transitions', () => {
    const { store, fleet, events } = scenario();
    fleet.breakdown(store, 'V-VAN-01');
    assert.equal(store.vehicles.get('V-VAN-01')!.status, 'broken_down');
    assert.throws(
      () => fleet.breakdown(store, 'V-VAN-01'),
      (e: unknown) => e instanceof FleetError && e.status === 409,
    );
    fleet.repair(store, 'V-VAN-01');
    assert.equal(store.vehicles.get('V-VAN-01')!.status, 'available');
    assert.throws(
      () => fleet.repair(store, 'V-NOPE'),
      (e: unknown) => e instanceof FleetError && e.status === 404,
    );
    assert.deepEqual(events, ['vehicle.breakdown', 'vehicle.repaired']);
  });
});
