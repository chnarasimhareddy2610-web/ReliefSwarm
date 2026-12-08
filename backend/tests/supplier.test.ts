import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DemandAgent } from '../src/agents/demand/demandAgent.ts';
import { planSourcing, waterFill, type DemandLine, type SourcingInput } from '../src/agents/supplier/sourcing.ts';
import { SupplierAgent, SupplierError } from '../src/agents/supplier/supplierAgent.ts';
import { InfrastructureMonitor } from '../src/agents/weather/infrastructure.ts';
import { AgentLog } from '../src/core/agentLog.ts';
import { EventBus } from '../src/core/eventBus.ts';
import { silentLogger } from '../src/core/logger.ts';
import type { Availability } from '../src/logistics/store.ts';
import { buildScenario } from '../src/logistics/scenario.ts';
import { LogisticsStore } from '../src/logistics/store.ts';
import { createDefaultRegistry } from '../src/regions/registry.ts';
import { NOW, fixedClock } from './helpers.ts';

const registry = createDefaultRegistry();
const hyderabad = registry.require('hyderabad');

const line = (over: Partial<DemandLine>): DemandLine => ({
  request_id: 'R1',
  facility_id: 'F1',
  node_id: 'F1',
  item_id: 'P01',
  quantity: 100,
  score: 50,
  band: 'P2',
  ...over,
});
const stock =
  (table: Record<string, number>) =>
  (supplierId: string, itemId: string): Availability => {
    const usable = table[`${supplierId}:${itemId}`] ?? 0;
    return { supplier_id: supplierId, item_id: itemId, on_hand: usable, reserved: 0, usable, blocked: null };
  };
/** Suppliers on a line: S1 at km 0, S2 at km 5, S3 at km 20; facilities near S1. */
const POS: Record<string, number> = { S1: 0, S2: 5, S3: 20, F1: 1, F2: 2, F3: 3 };
const base = (over: Partial<SourcingInput>): SourcingInput => ({
  lines: [],
  suppliers: ['S1', 'S2', 'S3'].map((id) => ({ supplier_id: id, node_id: id, lead_time_min: 0 })),
  availability: stock({}),
  travelTime: (a, b) => Math.abs((POS[a] ?? 0) - (POS[b] ?? 0)) * 120,
  facilityOperational: () => true,
  ...over,
});

describe('planSourcing (Agent 3 policy)', () => {
  it('serves everything from the nearest supplier when stock is plentiful', () => {
    const r = planSourcing(
      base({ lines: [line({}), line({ request_id: 'R2', facility_id: 'F2', node_id: 'F2' })], availability: stock({ 'S1:P01': 500, 'S2:P01': 500 }) }),
    );
    assert.deepEqual(
      r.allocations.map((a) => [a.request_id, a.supplier_id, a.quantity]),
      [
        ['R1', 'S1', 100],
        ['R2', 'S1', 100],
      ],
    );
    assert.equal(r.unmet.length, 0);
    assert.equal(r.rationed.length, 0);
  });

  it('splits a line across suppliers when no single one holds enough', () => {
    const r = planSourcing(base({ lines: [line({ quantity: 300 })], availability: stock({ 'S1:P01': 120, 'S2:P01': 100, 'S3:P01': 500 }) }));
    assert.equal(r.split_lines, 1);
    assert.equal(
      r.allocations.reduce((s, a) => s + a.quantity, 0),
      300,
    );
  });

  it('prefers one slightly slower supplier over a split', () => {
    // S1 is 2 min away with 50; S2 is 8 min away with all 100 (≤ 1.25 × is not met), S2 at 2.4 min would be.
    const near = planSourcing(
      base({ lines: [line({ quantity: 100 })], availability: stock({ 'S1:P01': 50, 'S2:P01': 200 }), travelTime: (a) => (a === 'S1' ? 100 : 120) }),
    );
    assert.deepEqual(
      near.allocations.map((a) => a.supplier_id),
      ['S2'],
    );
    const far = planSourcing(
      base({ lines: [line({ quantity: 100 })], availability: stock({ 'S1:P01': 50, 'S2:P01': 200 }), travelTime: (a) => (a === 'S1' ? 100 : 400) }),
    );
    assert.deepEqual(
      far.allocations.map((a) => a.supplier_id),
      ['S1', 'S2'],
    );
  });

  it('under shortage, serves P1 in full and shares the rest by need × priority', () => {
    const lines = [
      line({ request_id: 'P1', band: 'P1', score: 80, quantity: 300 }),
      line({ request_id: 'A', facility_id: 'F2', node_id: 'F2', score: 60, quantity: 400 }),
      line({ request_id: 'B', facility_id: 'F3', node_id: 'F3', score: 30, quantity: 400 }),
    ];
    const r = planSourcing(base({ lines, availability: stock({ 'S1:P01': 600 }) }));
    const got = (id: string) => r.allocations.filter((a) => a.request_id === id).reduce((s, a) => s + a.quantity, 0);
    assert.equal(got('P1'), 300);
    assert.equal(got('A') + got('B'), 300, 'all remaining stock is shared out');
    assert.ok(got('A') > got('B'), 'higher priority gets a larger share');
    assert.ok(got('B') > 0, 'lower priority is rationed, not starved');
    assert.equal(r.rationed[0]?.supply, 600);
    assert.ok(r.unmet.every((u) => u.reason === 'no_stock'));
  });

  it('water-fills without exceeding any line’s need and conserves supply', () => {
    const lines = [
      line({ quantity: 10, score: 90 }),
      line({ request_id: 'R2', quantity: 1000, score: 10 }),
      line({ request_id: 'R3', quantity: 500, score: 50 }),
    ];
    const shares = waterFill(lines, 700);
    const total = [...shares.values()].reduce((s, v) => s + v, 0);
    assert.equal(total, 700);
    for (const [l, q] of shares) assert.ok(q <= l.quantity);
    assert.equal(shares.get(lines[0]!), 10);
  });

  it('reports why a line cannot be met: damaged facility, no open road, blocked cold chain', () => {
    const damaged = planSourcing(base({ lines: [line({})], availability: stock({ 'S1:P01': 500 }), facilityOperational: () => false }));
    assert.equal(damaged.unmet[0]?.reason, 'facility_unreachable');
    const cut = planSourcing(base({ lines: [line({})], availability: stock({ 'S1:P01': 500 }), travelTime: () => null }));
    assert.equal(cut.unmet[0]?.reason, 'no_route');
    const cold = planSourcing(
      base({
        lines: [line({ item_id: 'P03' })],
        availability: (s, i) => ({ supplier_id: s, item_id: i, on_hand: 100, reserved: 0, usable: 0, blocked: 'power_outage' }),
      }),
    );
    assert.equal(cold.unmet[0]?.reason, 'cold_chain_unavailable');
    assert.match(cold.unmet[0]!.detail, /without power/);
  });
});

function hyderabadSetup() {
  const store = new LogisticsStore('hyderabad', buildScenario(hyderabad, 42, NOW));
  const bus = new EventBus({ logger: silentLogger });
  const events: string[] = [];
  bus.subscribe('*', (e) => void events.push(e.type));
  const log = new AgentLog();
  const demand = new DemandAgent({ bus, log, now: fixedClock });
  const supplier = new SupplierAgent({ bus, log, now: fixedClock });
  const infra = new InfrastructureMonitor({ bus, store: () => store, now: fixedClock });
  const ranked = () => demand.assess(store, hyderabad, () => ({ level: 'watch', score: 30 })).filter((r) => r.priority.outstanding_units > 0);
  const nodes = new Map(store.network.nodes.map((n) => [n.node_id, n]));
  const travel = (a: string, b: string) => Math.round(Math.hypot(nodes.get(a)!.lat - nodes.get(b)!.lat, nodes.get(a)!.lng - nodes.get(b)!.lng) * 400_000);
  return { store, events, log, supplier, infra, ranked, travel };
}

describe('SupplierAgent on the Hyderabad scenario', () => {
  it('gives the hospital (P1) all the O-negative blood there is and records the gap', () => {
    const { store, supplier, ranked, travel, events } = hyderabadSetup();
    const result = supplier.source(store, ranked(), travel);
    const usableBlood = [...store.suppliers.keys()].reduce((s, id) => s + store.availability(id, 'P05').usable, 0);
    const blood = result.allocations.filter((a) => a.item_id === 'P05');
    assert.equal(
      blood.reduce((s, a) => s + a.quantity, 0),
      usableBlood,
    );
    assert.ok(blood.every((a) => a.request_id === 'REQ-0001' && a.cold_chain));
    const gap = result.unmet.find((u) => u.item_id === 'P05');
    assert.equal(gap?.quantity, 60 - usableBlood);
    assert.ok(events.includes('sourcing.completed'));
  });

  it('moves insulin to the other cold store when the main one loses power (gaps #1 + #3)', () => {
    const { store, supplier, ranked, travel, infra } = hyderabadSetup();
    infra.report({ kind: 'power_outage', site_id: 'HYD-MED-01', source: 'operator' });
    const result = supplier.source(store, ranked(), travel);
    const insulin = result.allocations.filter((a) => a.item_id === 'P03');
    assert.ok(insulin.length > 0);
    assert.ok(insulin.every((a) => store.suppliers.get(a.supplier_id)?.site_id === 'HYD-MED-02'));
    assert.ok(
      result.unmet.some((u) => u.item_id === 'P03'),
      'the smaller store cannot cover all 220 vials',
    );
  });

  it('validates stock updates', () => {
    const { store, supplier } = hyderabadSetup();
    assert.throws(
      () => supplier.updateStock(store, 'SUP-01', 'P03', 10),
      (e: unknown) => e instanceof SupplierError && e.status === 422,
    );
    assert.throws(
      () => supplier.updateStock(store, 'SUP-99', 'P01', 10),
      (e: unknown) => e instanceof SupplierError && e.status === 404,
    );
    assert.equal(supplier.updateStock(store, 'SUP-01', 'P01', 5000).on_hand, 5000);
  });
});

describe('SupplierAgent on the ReliefAid Kartal dataset (shortage)', () => {
  it('shares 32,643 units across 46,624 demand without losing a unit', () => {
    const kartal = registry.require('kartal');
    const store = new LogisticsStore('kartal', buildScenario(kartal, 42, NOW));
    const bus = new EventBus({ logger: silentLogger });
    const log = new AgentLog();
    const demand = new DemandAgent({ bus, log, now: fixedClock });
    const supplier = new SupplierAgent({ bus, log, now: fixedClock });
    const ranked = demand.assess(store, kartal, () => ({ level: 'warning', score: 60 })).filter((r) => r.priority.outstanding_units > 0);
    const result = supplier.source(store, ranked, () => 600);
    const allocated = result.allocations.reduce((s, a) => s + a.quantity, 0);
    const requested = ranked.reduce((s, r) => s + r.priority.outstanding_units, 0);
    assert.equal(requested, 46_624);
    assert.equal(allocated, 32_643);
    assert.equal(allocated + result.unmet.reduce((s, u) => s + u.quantity, 0), requested);
    // Every demand point gets something; fill rates stay within a narrow band.
    const rates = ranked.map(
      (r) => result.allocations.filter((a) => a.request_id === r.request.request_id).reduce((s, a) => s + a.quantity, 0) / r.priority.outstanding_units,
    );
    assert.ok(Math.min(...rates) > 0.5, `min fill ${Math.min(...rates)}`);
    assert.equal(log.last('supplier')?.status, 'partial');
  });
});
