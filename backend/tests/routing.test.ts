import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RoadGraph, ROUTE_PROFILES, UNVERIFIED_RISK_FLOOR } from '../src/agents/routing/graph.ts';
import { riskWeightFor, RoutingAgent, RoutingError } from '../src/agents/routing/routingAgent.ts';
import { AgentLog } from '../src/core/agentLog.ts';
import { createRandom } from '../src/lib/random.ts';
import { buildScenario } from '../src/logistics/scenario.ts';
import { LogisticsStore } from '../src/logistics/store.ts';
import { createDefaultRegistry } from '../src/regions/registry.ts';
import { NOW, fixedClock } from './helpers.ts';

const hyderabad = createDefaultRegistry().require('hyderabad');
const fresh = () => new LogisticsStore('hyderabad', buildScenario(hyderabad, 42, NOW));
const DEPOT = 'HYD-DEP-01';
const HOSPITAL = 'HYD-HSP-01';

/** Closes a road the way an incident does: both carriageways. */
function close(store: LogisticsStore, edgeId: string) {
  const edge = store.edge(edgeId)!;
  for (const e of [edge, edge.twin_id ? store.edge(edge.twin_id) : undefined]) if (e) e.status = 'closed';
  store.network.graph_version++;
}

describe('RoadGraph search', () => {
  it('A* finds the same optimum as Dijkstra while settling fewer nodes', () => {
    const store = fresh();
    const graph = new RoadGraph(store.network);
    const rand = createRandom(7);
    const ids = store.network.nodes.map((n) => n.node_id);
    let astarTotal = 0;
    let dijkstraTotal = 0;
    for (let i = 0; i < 60; i++) {
      const from = ids[Math.floor(rand() * ids.length)]!;
      const to = ids[Math.floor(rand() * ids.length)]!;
      const a = graph.shortest(from, to);
      const d = graph.shortest(from, to, { algorithm: 'dijkstra' });
      assert.ok(a && d, `${from}→${to} should be connected`);
      assert.ok(Math.abs(a.cost - d.cost) < 1e-6, `${from}→${to}: A* ${a.cost} vs Dijkstra ${d.cost}`);
      astarTotal += a.expanded;
      dijkstraTotal += d.expanded;
    }
    assert.ok(astarTotal < dijkstraTotal, `A* ${astarTotal} should settle fewer than Dijkstra ${dijkstraTotal}`);
  });

  it('returns a connected, consistent path whose totals match its edges', () => {
    const store = fresh();
    const route = new RoadGraph(store.network).shortest(DEPOT, HOSPITAL)!;
    assert.equal(route.node_path[0], DEPOT);
    assert.equal(route.node_path.at(-1), HOSPITAL);
    assert.equal(route.node_path.length, route.edge_ids.length + 1);
    const edges = route.edge_ids.map((id) => store.edge(id)!);
    edges.forEach((e, i) => assert.equal(e.from, route.node_path[i]));
    assert.equal(
      route.distance_m,
      edges.reduce((s, e) => s + e.distance_m, 0),
    );
  });

  it('routes around a closed road and reports no route when a site is cut off', () => {
    const store = fresh();
    const graph = new RoadGraph(store.network);
    const before = graph.shortest(DEPOT, HOSPITAL)!;
    close(store, before.edge_ids[Math.floor(before.edge_ids.length / 2)]!);
    const after = graph.shortest(DEPOT, HOSPITAL)!;
    assert.ok(!after.edge_ids.includes(before.edge_ids[Math.floor(before.edge_ids.length / 2)]!));
    assert.ok(after.cost >= before.cost);
    for (const e of store.network.edges) if (e.to === HOSPITAL) close(store, e.edge_id);
    assert.equal(graph.shortest(DEPOT, HOSPITAL), null);
  });

  it('keeps standard vehicles out of flood water but lets high-clearance trucks wade through slowly', () => {
    const store = fresh();
    const graph = new RoadGraph(store.network);
    const base = graph.shortest(DEPOT, HOSPITAL)!;
    for (const id of base.edge_ids) store.edge(id)!.flooded = true;
    const standard = graph.shortest(DEPOT, HOSPITAL, { floodCapable: false });
    assert.ok(standard && standard.edge_ids.every((id) => !store.edge(id)!.flooded));
    const truck = graph.shortest(DEPOT, HOSPITAL, { floodCapable: true })!;
    assert.ok(truck.uses_flooded);
  });

  it('trades time for safety as the risk weight rises', () => {
    const store = fresh();
    const graph = new RoadGraph(store.network);
    const fastest = graph.shortest(DEPOT, HOSPITAL, { weights: ROUTE_PROFILES.fastest })!;
    for (const id of fastest.edge_ids) store.edge(id)!.risk = 9;
    const fastAgain = graph.shortest(DEPOT, HOSPITAL, { weights: ROUTE_PROFILES.fastest })!;
    const safest = graph.shortest(DEPOT, HOSPITAL, { weights: ROUTE_PROFILES.safest })!;
    assert.deepEqual(fastAgain.edge_ids, fastest.edge_ids, 'risk-blind routing ignores risk');
    assert.ok(safest.max_risk < 9, 'the safe route avoids the risk-9 road');
    assert.ok(safest.duration_s >= fastest.duration_s, 'safety costs time');
    assert.ok(safest.risk_exposure < fastAgain.risk_exposure);
  });

  it('never treats an unverified road as safe', () => {
    const store = fresh();
    const graph = new RoadGraph(store.network);
    const edge = store.network.edges[0]!;
    edge.risk = 0;
    edge.risk_unverified = true;
    const unknown = graph.edgeCost(edge, ROUTE_PROFILES.safest);
    edge.risk_unverified = false;
    edge.risk = UNVERIFIED_RISK_FLOOR;
    assert.equal(unknown, graph.edgeCost(edge, ROUTE_PROFILES.safest));
  });

  it('offers distinct alternatives', () => {
    const store = fresh();
    const routes = new RoadGraph(store.network).alternatives(DEPOT, HOSPITAL, 3);
    assert.ok(routes.length >= 2);
    assert.notDeepEqual(routes[0]!.edge_ids, routes[1]!.edge_ids);
  });
});

describe('RoutingAgent', () => {
  it('maps the slider to a monotonic risk weight (0 = fastest, 100 = safest)', () => {
    assert.equal(riskWeightFor(0), 0);
    assert.equal(riskWeightFor(100), ROUTE_PROFILES.safest.risk);
    assert.ok(riskWeightFor(40) < riskWeightFor(60));
  });

  it('compares profiles, logs the run and rejects unknown places', () => {
    const store = fresh();
    const log = new AgentLog();
    const agent = new RoutingAgent({ log, now: fixedClock });
    const result = agent.compare(store, DEPOT, HOSPITAL, { floodCapable: false, aversion: 40 });
    assert.ok(result.chosen);
    assert.ok(result.profiles.length >= 1);
    assert.ok((result.dijkstra_expanded ?? 0) >= result.chosen.expanded);
    assert.equal(log.last('routing')?.status, 'ok');
    assert.throws(
      () => agent.compare(store, 'HYD-XXX-99', HOSPITAL, { floodCapable: false, aversion: 40 }),
      (e: unknown) => e instanceof RoutingError && e.status === 404,
    );
  });

  it('recomputes cached drive times after the network changes', () => {
    const store = fresh();
    const agent = new RoutingAgent({ log: new AgentLog(), now: fixedClock });
    const before = agent.travelTime(store, false)(DEPOT, HOSPITAL)!;
    const route = agent.graph(store).shortest(DEPOT, HOSPITAL)!;
    for (const id of route.edge_ids) close(store, id);
    const after = agent.travelTime(store, false)(DEPOT, HOSPITAL);
    assert.ok(after === null || after > before);
  });

  it('flags a leg whose road closed or became too risky after approval', () => {
    const store = fresh();
    const agent = new RoutingAgent({ log: new AgentLog(), now: fixedClock });
    const leg = agent.leg(store, DEPOT, HOSPITAL, false)!;
    assert.equal(agent.legStatus(store, leg, 0, false, 7), 'ok');
    store.edge(leg.edge_ids.at(-1)!)!.risk = 9.5;
    assert.equal(agent.legStatus(store, leg, 0, false, 7), 'risky');
    close(store, leg.edge_ids.at(-1)!);
    assert.equal(agent.legStatus(store, leg, 0, false, 7), 'blocked');
    assert.equal(agent.legStatus(store, leg, leg.edge_ids.length, false, 7), 'ok', 'segments already driven do not matter');
  });
});
