import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InfrastructureMonitor, IncidentError } from '../src/agents/weather/infrastructure.ts';
import { EventBus } from '../src/core/eventBus.ts';
import { silentLogger } from '../src/core/logger.ts';
import type { SiteAssessment } from '../src/domain/types.ts';
import { PRODUCTS, loadOf } from '../src/logistics/catalog.ts';
import { applyHazardRisk, buildRoadNetwork } from '../src/logistics/roadNetwork.ts';
import { buildScenario } from '../src/logistics/scenario.ts';
import { LogisticsStore } from '../src/logistics/store.ts';
import { createDefaultRegistry } from '../src/regions/registry.ts';
import { NOW, fixedClock } from './helpers.ts';

const registry = createDefaultRegistry();
const hyderabad = registry.require('hyderabad');
const kartal = registry.require('kartal');

function freshStore(region = hyderabad) {
  return new LogisticsStore(region.region_id, buildScenario(region, 42, NOW));
}

function reachable(store: LogisticsStore, start: string, usable = (_e: { status: string }) => true): Set<string> {
  const adj = new Map<string, string[]>();
  for (const e of store.network.edges) if (usable(e)) adj.set(e.from, [...(adj.get(e.from) ?? []), e.to]);
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    for (const next of adj.get(queue.shift() as string) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

function assessment(siteId: string, level: SiteAssessment['level'], score: number, factors: SiteAssessment['factors'] = []): SiteAssessment {
  return { site_id: siteId, level, score, factors, data_quality: 'simulated', assessed_at: NOW.toISOString(), previous_level: null, trend: 'new', hold: null };
}

describe('scenario generation', () => {
  it('is reproducible: same seed gives identical data, another seed differs', () => {
    const a = JSON.stringify(buildScenario(hyderabad, 42, NOW));
    const b = JSON.stringify(buildScenario(hyderabad, 42, NOW));
    const c = JSON.stringify(buildScenario(hyderabad, 7, NOW));
    assert.equal(a, b);
    assert.notEqual(a, c);
  });

  it('references only existing sites, products and nodes', () => {
    for (const region of registry.list()) {
      const s = buildScenario(region, 42, NOW);
      const nodes = new Set(s.network.nodes.map((n) => n.node_id));
      const products = new Set(PRODUCTS.map((p) => p.item_id));
      for (const site of region.sites) assert.ok(nodes.has(site.site_id), `${site.site_id} is a road node`);
      for (const v of s.vehicles) assert.ok(nodes.has(v.node_id) && nodes.has(v.home_node_id));
      for (const sup of s.suppliers) assert.ok(nodes.has(sup.node_id));
      for (const row of s.inventory) {
        assert.ok(products.has(row.item_id));
        assert.ok(row.on_hand >= 0 && Number.isInteger(row.on_hand) && row.reserved === 0);
      }
      for (const r of s.requests) {
        assert.ok(region.sites.some((site) => site.site_id === r.facility_id));
        assert.ok(Date.parse(r.deadline) > Date.parse(r.created_at));
        assert.ok(r.lines.every((l) => l.requested > 0 && Number.isInteger(l.requested)));
      }
      assert.equal(new Set(s.vehicles.map((v) => v.vehicle_id)).size, s.vehicles.length, 'unique vehicle ids');
    }
  });

  it('stores cold-chain items only where there is cold storage', () => {
    const s = buildScenario(hyderabad, 42, NOW);
    const cold = new Set(PRODUCTS.filter((p) => p.cold_chain).map((p) => p.item_id));
    for (const row of s.inventory.filter((r) => cold.has(r.item_id))) {
      assert.ok(s.suppliers.find((sup) => sup.supplier_id === row.supplier_id)?.cold_storage);
    }
  });

  it('reproduces the Kartal ReliefAid instance: one depot, its supply and its 3-vehicle fleet', () => {
    const s = buildScenario(kartal, 42, NOW);
    assert.equal(s.suppliers.length, 1);
    assert.equal(s.inventory[0]?.on_hand, 32643);
    assert.equal(s.vehicles.length, 3);
    assert.ok(s.vehicles.every((v) => v.capacity_kg === 13057));
    const demand = s.requests.reduce((sum, r) => sum + (r.lines[0]?.requested ?? 0), 0);
    assert.ok(demand > 32643, 'dataset demand exceeds supply, so rationing is required');
  });
});

describe('road network', () => {
  it('is connected, bidirectional and has positive lengths', () => {
    for (const region of registry.list()) {
      const store = freshStore(region);
      const all = reachable(store, store.network.nodes[0]!.node_id);
      assert.equal(all.size, store.network.nodes.length, `${region.region_id} graph is connected`);
      for (const e of store.network.edges) {
        assert.ok(e.distance_m > 0 && e.travel_time_s > 0);
        const twin = store.edge(e.twin_id!);
        assert.ok(twin && twin.from === e.to && twin.to === e.from);
      }
    }
  });

  it('marks river crossings as bridges in Hyderabad only', () => {
    assert.ok(buildRoadNetwork(hyderabad, 42).edges.some((e) => e.road_class === 'bridge'));
    assert.ok(!buildRoadNetwork(kartal, 42).edges.some((e) => e.road_class === 'bridge'));
  });

  it('derives road risk from nearby site assessments and flags missing data as unverified', () => {
    const net = buildRoadNetwork(hyderabad, 42);
    const camp = hyderabad.sites.find((s) => s.site_id === 'HYD-CMP-01')!;
    const assessments = hyderabad.sites.map((s) =>
      assessment(s.site_id, s.site_id === camp.site_id ? 'severe' : 'normal', s.site_id === camp.site_id ? 90 : 5),
    );
    const changed = applyHazardRisk(net, assessments, hyderabad);
    assert.ok(changed.length > 0);
    const touching = net.edges.filter((e) => e.from === camp.site_id);
    assert.ok(
      touching.every((e) => e.risk >= 5 && e.flooded),
      'roads at a severe site are high risk and flooded',
    );
    const far = net.edges.filter((e) => e.from === 'HYD-CMP-07');
    assert.ok(
      far.every((e) => e.risk < 2 && !e.flooded),
      'distant roads stay low risk',
    );
    assert.equal(applyHazardRisk(net, assessments, hyderabad).length, 0, 'unchanged input → no change event');

    const unknown = hyderabad.sites.map((s) => assessment(s.site_id, 'unknown', 0));
    applyHazardRisk(net, unknown, hyderabad);
    assert.ok(net.edges.every((e) => e.risk_unverified));
  });
});

describe('LogisticsStore reservations', () => {
  it('reserves all lines or none, and replays an idempotency key without double-booking', () => {
    const store = freshStore();
    const row = store.row('SUP-01', 'P01')!;
    const before = row.on_hand;
    const fail = store.reserve(
      'k1',
      'SUP-01',
      [
        { item_id: 'P01', quantity: 10 },
        { item_id: 'P01', quantity: before },
      ],
      NOW,
    );
    assert.equal(fail.ok, false);
    assert.equal(row.reserved, 0, 'nothing reserved when one line is short');

    const ok = store.reserve('k2', 'SUP-01', [{ item_id: 'P01', quantity: 100 }], NOW);
    assert.ok(ok.ok && !ok.replayed);
    store.bindOrder('k2', {
      order_id: 'ORD-x',
      idempotency_key: 'k2',
      trip_id: 'T',
      supplier_id: 'SUP-01',
      lines: [{ item_id: 'P01', quantity: 100, request_id: 'R', unit_cost: 1 }],
      status: 'reserved',
      total_cost: 100,
      created_at: '',
      updated_at: '',
      driver_instruction: '',
      dry_run: true,
    });
    const replay = store.reserve('k2', 'SUP-01', [{ item_id: 'P01', quantity: 100 }], NOW);
    assert.ok(replay.ok && replay.replayed);
    assert.equal(row.reserved, 100, 'replay does not reserve again');
    assert.equal(store.availability('SUP-01', 'P01').usable, before - 100);

    store.pickup('SUP-01', [{ item_id: 'P01', quantity: 60 }], NOW);
    store.release('SUP-01', [{ item_id: 'P01', quantity: 40 }], NOW);
    assert.equal(row.on_hand, before - 60);
    assert.equal(row.reserved, 0);
  });

  it('blocks refrigerated stock when the supplier loses power', () => {
    const store = freshStore();
    const cold = [...store.suppliers.values()].find((s) => s.cold_storage)!;
    assert.ok(store.availability(cold.supplier_id, 'P03').usable > 0);
    cold.power = 'outage';
    assert.deepEqual([store.availability(cold.supplier_id, 'P03').usable, store.availability(cold.supplier_id, 'P03').blocked], [0, 'power_outage']);
    assert.ok(store.availability(cold.supplier_id, 'P06').usable > 0, 'ambient stock is unaffected');
  });

  it('computes load weight, volume and cold-chain need', () => {
    assert.deepEqual(
      loadOf([
        { item_id: 'P01', quantity: 100 },
        { item_id: 'P03', quantity: 10 },
      ]),
      { weight_kg: 105.5, volume_l: 111, cold_chain: true },
    );
  });
});

describe('InfrastructureMonitor (Agent 1, gap #1)', () => {
  function setup() {
    const store = freshStore();
    const bus = new EventBus({ logger: silentLogger });
    const types: string[] = [];
    bus.subscribe('*', (e) => void types.push(e.type));
    return { store, bus, types, monitor: new InfrastructureMonitor({ bus, store: () => store, now: fixedClock }) };
  }

  it('closes both carriageways of a road and reopens them when resolved', () => {
    const { store, monitor, types } = setup();
    const edge = store.network.edges[0]!;
    const version = store.network.graph_version;
    const incident = monitor.report({ kind: 'debris', edge_id: edge.edge_id, source: 'operator', note: 'Tree down' });
    assert.equal(edge.status, 'closed');
    assert.equal(store.edge(edge.twin_id!)!.status, 'closed');
    assert.ok(store.network.graph_version > version);
    monitor.resolve(incident.incident_id);
    assert.equal(edge.status, 'open');
    assert.deepEqual(types, ['infrastructure.incident_reported', 'infrastructure.incident_resolved']);
  });

  it('keeps a road closed while another incident on it is active', () => {
    const { store, monitor } = setup();
    const edge = store.network.edges[2]!;
    const first = monitor.report({ kind: 'road_closure', edge_id: edge.edge_id, source: 'simulation' });
    monitor.report({ kind: 'debris', edge_id: edge.twin_id!, source: 'simulation' });
    monitor.resolve(first.incident_id);
    assert.equal(edge.status, 'closed');
  });

  it('only collapses bridges, and rejects unknown targets', () => {
    const { store, monitor } = setup();
    const road = store.network.edges.find((e) => e.road_class !== 'bridge')!;
    const bridge = store.network.edges.find((e) => e.road_class === 'bridge')!;
    assert.throws(
      () => monitor.report({ kind: 'bridge_collapse', edge_id: road.edge_id, source: 'operator' }),
      (e: unknown) => e instanceof IncidentError && e.status === 422,
    );
    assert.throws(() => monitor.report({ kind: 'road_closure', edge_id: 'E-999Z', source: 'operator' }), IncidentError);
    assert.throws(() => monitor.report({ kind: 'power_outage', site_id: 'J-001', source: 'operator' }), IncidentError);
    assert.equal(monitor.report({ kind: 'bridge_collapse', edge_id: bridge.edge_id, source: 'operator' }).severity, 'major');
  });

  it('a power outage at a cold store makes its refrigerated stock unusable; damage takes it offline', () => {
    const { store, monitor } = setup();
    const cold = [...store.suppliers.values()].find((s) => s.cold_storage)!;
    const outage = monitor.report({ kind: 'power_outage', site_id: cold.site_id, source: 'simulation' });
    assert.equal(store.availability(cold.supplier_id, 'P03').blocked, 'power_outage');
    monitor.resolve(outage.incident_id);
    assert.equal(store.availability(cold.supplier_id, 'P03').blocked, null);
    monitor.report({ kind: 'facility_damage', site_id: cold.site_id, source: 'simulation' });
    assert.equal(cold.status, 'offline');
    assert.equal(store.siteState(cold.site_id).operational, false);
  });

  it('publishes road risk only when a weather scan changes it materially', () => {
    const { monitor, types } = setup();
    const assessments = hyderabad.sites.map((s) =>
      assessment(s.site_id, s.site_id === 'HYD-CMP-02' ? 'severe' : 'normal', s.site_id === 'HYD-CMP-02' ? 85 : 3),
    );
    assert.ok(monitor.applyHazard(assessments, hyderabad).length > 0);
    assert.equal(monitor.applyHazard(assessments, hyderabad).length, 0);
    assert.deepEqual(types, ['road.risk_updated']);
  });
});
