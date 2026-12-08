import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { approvalReasons } from '../src/agents/coordinator/approvalPolicy.ts';
import { SavingsSolver } from '../src/agents/fleet/solvers.ts';
import { EventBus } from '../src/core/eventBus.ts';
import type { DomainEvent } from '../src/core/events.ts';
import { silentLogger } from '../src/core/logger.ts';
import type { Trip } from '../src/domain/logistics.ts';
import type { LogisticsStore } from '../src/logistics/store.ts';
import { createDefaultRegistry } from '../src/regions/registry.ts';
import { LogisticsService, type LogisticsSettings } from '../src/services/logistics.ts';
import { NOW } from './helpers.ts';

const hyderabad = createDefaultRegistry().require('hyderabad');

/** A logistics runtime on the seeded Hyderabad scenario with a hand-driven clock. */
function harness(overrides: Partial<LogisticsSettings> = {}) {
  let t = NOW.getTime();
  const bus = new EventBus({ logger: silentLogger });
  const events: DomainEvent[] = [];
  bus.subscribe('*', (e) => {
    events.push(e);
  });
  const svc = new LogisticsService({
    bus,
    llm: null,
    solver: new SavingsSolver(),
    settings: { seed: 42, simSpeedup: 30, autoDispatch: true, approvalRiskThreshold: 7, ...overrides },
    region: () => hyderabad,
    assessments: () => null,
    autoPlan: false,
    now: () => new Date(t),
  });
  svc.tick(); // start the clock
  const advance = (ms: number) => {
    t += ms;
    svc.tick();
  };
  /** Advances in small steps until the predicate holds (or fails after `limit` steps). */
  const until = (predicate: () => boolean, stepMs = 5_000, limit = 2_000) => {
    for (let i = 0; i < limit && !predicate(); i++) advance(stepMs);
    assert.ok(predicate(), 'condition never reached');
  };
  return { svc, store: svc.store(), events, advance, until, types: (): string[] => events.map((e) => e.type) };
}

const trips = (store: LogisticsStore) => [...store.trips.values()];

/** Every unit held for an open order is reserved at its supplier exactly once. */
function assertReservationsBalance(store: LogisticsStore) {
  const expected = new Map<string, number>();
  for (const order of store.orders.values()) {
    if (order.status !== 'reserved') continue;
    for (const line of order.lines)
      expected.set(`${order.supplier_id}:${line.item_id}`, (expected.get(`${order.supplier_id}:${line.item_id}`) ?? 0) + line.quantity);
  }
  for (const row of store.inventory())
    assert.equal(row.reserved, expected.get(`${row.supplier_id}:${row.item_id}`) ?? 0, `${row.supplier_id}/${row.item_id} reserved`);
}

describe('Coordinator planning round (Agent 7)', () => {
  it('turns ranked demand into reserved, dispatched trips and holds only what needs a person', async () => {
    const { svc, store, types } = harness();
    const plan = await svc.plan('test');

    assert.ok(plan.trip_ids.length > 0);
    assert.equal(plan.solver.name, 'savings-2opt');
    assert.match(plan.explanation ?? '', /trip/);
    for (const id of plan.trip_ids) {
      const trip = store.trips.get(id)!;
      assert.equal(trip.status === 'awaiting_approval', trip.approval.required, `${id} status matches approval`);
      if (!trip.approval.required) assert.equal(trip.status, 'dispatched');
      assert.ok(
        [...store.orders.values()].some((o) => o.trip_id === id && o.dry_run),
        `${id} has a dry-run order`,
      );
    }
    assertReservationsBalance(store);
    assert.deepEqual(
      ['demand.prioritised', 'sourcing.completed', 'fleet.assigned', 'order.reserved', 'delivery.dispatched', 'plan.proposed'].filter(
        (t) => !types().includes(t),
      ),
      [],
    );
  });

  it('holds the trips carrying a partly-fulfilled life-saving hospital line, and only those (gap #4)', async () => {
    const { svc, store } = harness();
    const plan = await svc.plan('test');
    const blood = plan.unmet.find((u) => u.item_id === 'P05');
    assert.ok(blood, 'O-negative blood is short in the scenario');

    const held = trips(store).filter((t) => t.status === 'awaiting_approval');
    assert.ok(held.length > 0);
    for (const trip of held) {
      assert.ok(trip.approval.reasons.some((r) => r.rule === 'partial_life_critical'));
      assert.ok(
        trip.stops.some((s) => s.items.some((i) => i.item_id === 'P05')),
        `${trip.trip_id} carries the short item`,
      );
    }
    // Other trips to the same hospital are not held for a shortfall they do not carry.
    const hospitalTrips = trips(store).filter((t) => t.stops.some((s) => s.kind === 'drop' && s.site_id === blood.facility_id));
    assert.ok(hospitalTrips.length > held.length);
    // And the P1 shortfall is escalated.
    assert.ok(svc.snapshot().coordinator.escalations.some((e) => e.rule === 'unmet_p1' && e.ref_id === blood.request_id));
  });

  it('requires approval for any route above the risk threshold (gap #4)', async () => {
    const { svc, store } = harness();
    for (const edge of store.network.edges) {
      edge.risk = 8;
      edge.risk_unverified = false;
    }
    store.network.graph_version++;
    await svc.plan('test');
    const all = trips(store);
    assert.ok(all.length > 0);
    for (const trip of all) {
      assert.equal(trip.status, 'awaiting_approval');
      assert.ok(trip.approval.reasons.some((r) => r.rule === 'route_risk' && /8\.0\/10/.test(r.detail)));
    }
  });

  it('asks a person when two high-priority facilities compete for the last vehicle (gap #4)', () => {
    const trip = { trip_id: 'TRP-0001', max_risk: 2, legs: [], stops: [] } as unknown as Trip;
    const reasons = approvalReasons(trip, {
      riskThreshold: 7,
      sites: new Map(),
      unmet: [],
      siteName: (id) => id,
      contention: [{ winner_trip_id: 'TRP-0001', vehicle_id: 'V-RFR-01', winner_facility_ids: ['A'], loser_facility_ids: ['B'], detail: 'B waits.' }],
    });
    assert.deepEqual(
      reasons.map((r) => r.rule),
      ['vehicle_contention'],
    );
    assert.match(reasons[0]!.detail, /A chosen over B/);
  });

  it('re-planning does not reserve the same goods or vehicle twice', async () => {
    const { svc, store } = harness({ autoDispatch: false });
    const first = await svc.plan('test');
    const second = await svc.plan('test');
    assertReservationsBalance(store);
    const busy = trips(store)
      .filter((t) => t.status === 'proposed' || t.status === 'awaiting_approval')
      .map((t) => t.vehicle_id);
    assert.equal(new Set(busy).size, busy.length, 'no vehicle is on two trips');
    assert.ok(second.trip_ids.length <= first.trip_ids.length);
  });

  it('repeating a plan does not repeat escalations or add empty plans to the history', async () => {
    const { svc, store } = harness();
    await svc.plan('test');
    await svc.plan('test');
    const plans = store.plans.length;
    await svc.plan('test');
    assert.equal(store.plans.length, plans, 'an unchanged empty round is not recorded');
    const escalations = svc.snapshot().coordinator.escalations;
    const keys = escalations.map((e) => `${e.rule}:${e.ref_id}`);
    assert.equal(new Set(keys).size, keys.length, 'one escalation per rule and subject');
  });

  it('dispatches manually when automatic dispatch is off', async () => {
    const { svc, store } = harness({ autoDispatch: false });
    await svc.plan('test');
    const proposed = trips(store).find((t) => t.status === 'proposed')!;
    const waiting = trips(store).find((t) => t.status === 'awaiting_approval')!;
    assert.throws(() => svc.dispatchTrip(waiting.trip_id), /needs approval/);
    assert.throws(() => svc.approveTrip(proposed.trip_id, 'operator'), /does not need approval/);
    svc.dispatchTrip(proposed.trip_id);
    assert.equal(proposed.status, 'dispatched');
    assert.equal(store.vehicles.get(proposed.vehicle_id)!.status, 'en_route');
    assert.ok(proposed.stops.every((s) => s.eta !== null));
    assert.throws(() => svc.dispatchTrip(proposed.trip_id), /only planned trips/);
  });
});

describe('Coordinator operator decisions', () => {
  it('approval dispatches the held trip', async () => {
    const { svc, store, types } = harness();
    await svc.plan('test');
    const waiting = trips(store).find((t) => t.status === 'awaiting_approval')!;
    svc.approveTrip(waiting.trip_id, 'operator');
    assert.equal(waiting.status, 'dispatched');
    assert.equal(waiting.approval.decision, 'approved');
    assert.ok(types().includes('plan.approved'));
  });

  it('rejection releases stock and the vehicle, and keeps the facility out of planning for a while', async () => {
    const { svc, store, advance } = harness();
    await svc.plan('test');
    const waiting = trips(store).find((t) => t.status === 'awaiting_approval')!;
    const facility = waiting.stops.find((s) => s.kind === 'drop')!.site_id;
    svc.rejectTrip(waiting.trip_id, 'operator', 'Road reported unsafe');

    assert.equal(waiting.status, 'cancelled');
    assert.equal([...store.orders.values()].find((o) => o.trip_id === waiting.trip_id)!.status, 'cancelled');
    assert.equal(store.vehicles.get(waiting.vehicle_id)!.status, 'available');
    assertReservationsBalance(store);
    assert.ok(svc.snapshot().coordinator.holds.some((h) => h.facility_id === facility));

    const replan = await svc.plan('test');
    assert.ok(replan.unmet.some((u) => u.facility_id === facility && u.reason === 'operator_hold'));
    assert.ok(replan.trip_ids.every((id) => !store.trips.get(id)!.stops.some((s) => s.site_id === facility)));

    advance(11 * 60_000);
    assert.equal(svc.snapshot().coordinator.holds.length, 0);
  });
});

describe('Coordinator clock and exceptions', () => {
  it('moves vehicles, delivers with proof, and frees them at the end', async () => {
    const { svc, store, until, types } = harness();
    await svc.plan('test');
    const moving = trips(store).filter((t) => t.status === 'dispatched');
    until(() => moving.every((t) => t.status === 'completed'));

    for (const trip of moving) {
      assert.ok(trip.stops.every((s) => s.status === 'done'));
      assert.equal(store.vehicles.get(trip.vehicle_id)!.status, 'available');
    }
    const records = store.deliveries.filter((d) => moving.some((t) => t.trip_id === d.trip_id));
    assert.ok(records.length > 0);
    for (const d of records) {
      assert.equal(d.outcome, 'delivered');
      assert.match(d.proof_token, /^[0-9a-f]{12}$/);
      const line = store.requests.get(d.request_id)!.lines.find((l) => l.item_id === d.item_id)!;
      assert.ok(line.delivered >= d.delivered);
    }
    assertReservationsBalance(store);
    assert.ok(types().includes('delivery.completed') && types().includes('trip.completed'));
  });

  it('a breakdown after pickup re-queues the undelivered goods with a priority boost (gap #2)', async () => {
    const { svc, store, until, types } = harness();
    await svc.plan('test');
    const trip = trips(store).find((t) => t.status === 'dispatched' && t.stops.filter((s) => s.kind === 'drop').length >= 1)!;
    until(() => trip.stops[0]!.status === 'done', 1_000);
    assert.ok(
      trip.stops.some((s) => s.kind === 'drop' && s.status === 'pending'),
      'still has goods on board',
    );

    const result = svc.breakdown(trip.vehicle_id);
    assert.equal(trip.status, 'failed');
    assert.equal(store.vehicles.get(trip.vehicle_id)!.status, 'broken_down');
    assert.ok(result.requeued.length > 0);
    for (const id of result.requeued) {
      const request = store.requests.get(id)!;
      assert.equal(request.source, 'deficit');
      assert.ok(request.boost > 0);
      assert.ok(
        store.priorities.get(id)!.contributions.some((f) => f.points === request.boost),
        'boost shows in the priority breakdown',
      );
    }
    assert.ok(types().includes('delivery.partial') && types().includes('request.requeued'));
    assert.ok(svc.snapshot().coordinator.escalations.some((e) => e.rule === 'breakdown' && e.ref_id === trip.trip_id));

    assert.equal(svc.repair(trip.vehicle_id).status, 'available');
  });

  it('a breakdown before pickup releases the reservation instead of re-queuing', async () => {
    const { svc, store } = harness({ autoDispatch: false });
    await svc.plan('test');
    const trip = trips(store).find((t) => t.status === 'proposed')!;
    const result = svc.breakdown(trip.vehicle_id);
    assert.deepEqual(result.requeued, []);
    assert.equal([...store.orders.values()].find((o) => o.trip_id === trip.trip_id)!.status, 'cancelled');
    assertReservationsBalance(store);
  });

  it('re-routes a moving vehicle around a road that closes ahead of it', async () => {
    const { svc, store, advance, types } = harness();
    await svc.plan('test');
    advance(1_000);
    const trip = trips(store).find((t) => t.status === 'dispatched' || t.status === 'in_transit')!;
    const lastLeg = trip.legs.at(-1)!;
    const target = lastLeg.edge_ids[Math.floor(lastLeg.edge_ids.length / 2)]!;
    svc.reportIncident({ kind: 'road_closure', edge_id: target, source: 'operator' });

    if (trip.status === 'failed') {
      assert.ok(types().includes('route.blocked'));
    } else {
      assert.ok(types().includes('route.rerouted'));
      assert.ok(trip.reroutes >= 1);
      assert.ok(!trip.legs.at(-1)!.edge_ids.includes(target), 'closed road is no longer on the route');
    }
  });

  it('a short delivery report re-queues the missing units', async () => {
    const { svc, store, until } = harness();
    await svc.plan('test');
    until(() => store.deliveries.length > 0);
    const record = store.deliveries.find((d) => d.delivered >= 2)!;
    const { record: updated, requeued } = svc.reportShortDelivery(record.delivery_id, record.delivered - 2, 'Two cartons damaged');
    assert.equal(updated.outcome, 'partial');
    assert.ok(requeued);
    assert.equal(requeued.lines[0]!.requested, 2);
    assert.throws(() => svc.reportShortDelivery(record.delivery_id, 0, ''), /Only a completed delivery/);
  });
});
