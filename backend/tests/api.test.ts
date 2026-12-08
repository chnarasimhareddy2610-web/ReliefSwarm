import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { SavingsSolver } from '../src/agents/fleet/solvers.ts';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { buildContainer, type Container } from '../src/container.ts';
import { silentLogger } from '../src/core/logger.ts';
import { RegionRegistry } from '../src/regions/registry.ts';
import type { OperationsSnapshot } from '../src/services/operations.ts';
import type { Alert } from '../src/domain/types.ts';
import { ScriptedWeatherProvider, SITE_A, TEST_REGION, emptyFeed, fixedClock, stubFetch } from './helpers.ts';

const TOKEN = 'test-operator-token-0123456789';

type ErrorBody = { error: { code: string; message: string } };
const snapshotOf = async (res: Response) => (await res.json()) as OperationsSnapshot;
const errorOf = async (res: Response) => (await res.json()) as ErrorBody;

describe('HTTP API', () => {
  let server: Server;
  let base: string;
  let container: Container;
  const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };

  before(async () => {
    const config = loadConfig({ NODE_ENV: 'test', OPERATOR_TOKEN: TOKEN, DEFAULT_REGION: 'test-region', WEATHER_MODE: 'live' });
    container = buildContainer(config, silentLogger, {
      regions: new RegionRegistry([TEST_REGION]),
      now: fixedClock,
      liveWeather: new ScriptedWeatherProvider(),
      feeds: [emptyFeed],
      fetchImpl: stubFetch({ 'flood-api': { daily: { time: [], river_discharge: [] } } }),
      solver: new SavingsSolver(),
      autoPlan: false,
    });
    const app = createApp({
      operations: container.operations,
      stream: container.stream,
      logger: silentLogger,
      corsOrigins: ['http://localhost:5173'],
      operatorToken: TOKEN,
    });
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await container.operations.scan('startup');
  });

  after(() => {
    container.stream.close();
    server.closeAllConnections();
    server.close();
  });

  it('serves health and a snapshot without credentials', async () => {
    assert.equal((await fetch(`${base}/health`)).status, 200);
    const res = await fetch(`${base}/api/snapshot`);
    assert.equal(res.status, 200);
    const body = await snapshotOf(res);
    assert.equal(body.region.region_id, 'test-region');
    assert.equal(body.weather?.assessments.length, TEST_REGION.sites.length);
    assert.equal(body.agents.length, 7);
    assert.equal(body.agents[0]?.status, 'online');
  });

  it('sets security headers and hides the framework', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('content-security-policy'));
  });

  it('only allows listed CORS origins', async () => {
    const ok = await fetch(`${base}/health`, { headers: { origin: 'http://localhost:5173' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    const evil = await fetch(`${base}/health`, { headers: { origin: 'https://evil.example' } });
    assert.equal(evil.headers.get('access-control-allow-origin'), null);
  });

  it('rejects mutations without a valid operator token and changes nothing', async () => {
    const before = (await snapshotOf(await fetch(`${base}/api/snapshot`))).settings;
    for (const headers of [{ 'content-type': 'application/json' }, { ...auth, authorization: 'Bearer wrong-token-wrong-token' }]) {
      const res = await fetch(`${base}/api/operations/settings`, { method: 'PUT', headers, body: JSON.stringify({ mode: 'simulation' }) });
      assert.equal(res.status, 401);
      assert.ok(res.headers.get('www-authenticate'));
    }
    const afterSettings = (await snapshotOf(await fetch(`${base}/api/snapshot`))).settings;
    assert.deepEqual(afterSettings, before);
  });

  it('validates request bodies strictly', async () => {
    const bad = await fetch(`${base}/api/operations/settings`, { method: 'PUT', headers: auth, body: JSON.stringify({ mode: 'chaos' }) });
    assert.equal(bad.status, 400);
    assert.equal((await errorOf(bad)).error.code, 'validation_failed');

    const extra = await fetch(`${base}/api/simulation/conditions`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ kind: 'cloudburst', target_site_id: SITE_A.site_id, sql: 'DROP TABLE' }),
    });
    assert.equal(extra.status, 400);

    const malformed = await fetch(`${base}/api/operations/settings`, { method: 'PUT', headers: auth, body: '{not json' });
    assert.equal(malformed.status, 400);
  });

  it('rejects oversized bodies', async () => {
    const res = await fetch(`${base}/api/alerts/00000000-0000-4000-8000-000000000000/acknowledge`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ note: 'x'.repeat(20_000) }),
    });
    assert.equal(res.status, 413);
  });

  it('refuses simulation injection while in live mode', async () => {
    const res = await fetch(`${base}/api/simulation/conditions`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ kind: 'cloudburst', target_site_id: SITE_A.site_id }),
    });
    assert.equal(res.status, 409);
  });

  it('runs the full operator flow: simulate → alert → acknowledge → clear', async () => {
    const switched = await fetch(`${base}/api/operations/settings`, { method: 'PUT', headers: auth, body: JSON.stringify({ mode: 'simulation' }) });
    assert.equal(switched.status, 200);

    const unknownSite = await fetch(`${base}/api/simulation/conditions`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ kind: 'cloudburst', target_site_id: 'ZZZ-CMP-99' }),
    });
    assert.equal(unknownSite.status, 404);

    const injected = await fetch(`${base}/api/simulation/conditions`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ kind: 'cloudburst', target_site_id: SITE_A.site_id }),
    });
    assert.equal(injected.status, 201);

    const snapshot = await snapshotOf(await fetch(`${base}/api/snapshot`));
    const alert = snapshot.weather?.alerts.find((a) => a.site_id === SITE_A.site_id);
    assert.ok(alert);
    assert.equal(alert.level, 'severe');
    assert.ok(snapshot.events.some((e) => e.event.type === 'hazard.risk_changed'));

    const ack = await fetch(`${base}/api/alerts/${alert.alert_id}/acknowledge`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ note: 'Team notified' }),
    });
    assert.equal(ack.status, 200);
    assert.equal(((await ack.json()) as { alert: Alert }).alert.status, 'acknowledged');

    const again = await fetch(`${base}/api/alerts/${alert.alert_id}/acknowledge`, { method: 'POST', headers: auth, body: '{}' });
    assert.equal(again.status, 409);

    assert.equal((await fetch(`${base}/api/simulation/conditions`, { method: 'DELETE', headers: auth })).status, 200);
    const scan = await fetch(`${base}/api/weather/scan`, { method: 'POST', headers: auth });
    assert.equal(scan.status, 200);
    const final = await snapshotOf(await fetch(`${base}/api/snapshot`));
    assert.equal(final.weather?.assessments.find((a) => a.site_id === SITE_A.site_id)?.level, 'normal');
  });

  it('streams a snapshot over Server-Sent Events', async () => {
    const controller = new AbortController();
    const res = await fetch(`${base}/api/stream`, { signal: controller.signal });
    assert.equal(res.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const reader = res.body!.getReader();
    let text = '';
    while (!text.includes('event: snapshot')) text += new TextDecoder().decode((await reader.read()).value);
    controller.abort();
    assert.match(text, /event: snapshot\ndata: \{/);
  });

  it('creates, ranks and cancels a relief request (Agent 2)', async () => {
    const post = (path: string, body: unknown) => fetch(`${base}/api${path}`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    const bad = await post('/requests', { facility_id: SITE_A.site_id, items: [], deadline_hours: 4 });
    assert.equal(bad.status, 400);
    assert.ok(Array.isArray(((await bad.json()) as { error: { details: unknown[] } }).error.details));

    const created = await post('/requests', { facility_id: SITE_A.site_id, items: [{ item_id: 'P01', quantity: 120 }], deadline_hours: 3 });
    assert.equal(created.status, 201);
    const { request } = (await created.json()) as { request: { request_id: string } };
    const snap = await snapshotOf(await fetch(`${base}/api/snapshot`));
    const ranked = snap.logistics.requests.find((r) => r.request_id === request.request_id);
    assert.ok(ranked?.priority, 'the new request is scored immediately');
    assert.equal(snap.agents.find((a) => a.agent_id === 'demand-priority')?.status, 'online');

    const cancelled = await post(`/requests/${request.request_id}/cancel`, { reason: 'Duplicate entry' });
    assert.equal(cancelled.status, 200);
    assert.equal((await post(`/requests/${request.request_id}/cancel`, { reason: 'Again' })).status, 409);
    assert.equal((await post('/requests/REQ-9999/cancel', { reason: 'Missing' })).status, 404);
  });

  it('parses a field report into a draft without creating a request', async () => {
    const before = (await snapshotOf(await fetch(`${base}/api/snapshot`))).logistics.requests.length;
    const res = await fetch(`${base}/api/requests/parse`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ text: 'Camp A needs 200 bottles of water within 5 hours' }),
    });
    assert.equal(res.status, 200);
    const { draft } = (await res.json()) as { draft: { facility_id: string; items: unknown[]; parsed_by: string } };
    assert.equal(draft.facility_id, SITE_A.site_id);
    assert.deepEqual(draft.items, [{ item_id: 'P01', quantity: 200 }]);
    assert.equal(draft.parsed_by, 'rules');
    assert.equal((await snapshotOf(await fetch(`${base}/api/snapshot`))).logistics.requests.length, before);
  });

  it('reports and resolves a road closure (gap #1)', async () => {
    const snap = await snapshotOf(await fetch(`${base}/api/snapshot`));
    const road = snap.logistics.network.roads[0]!;
    const missingTarget = await fetch(`${base}/api/incidents`, { method: 'POST', headers: auth, body: JSON.stringify({ kind: 'road_closure' }) });
    assert.equal(missingTarget.status, 400);
    const res = await fetch(`${base}/api/incidents`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ kind: 'road_closure', edge_id: road.edge_id, note: 'Waterlogged underpass' }),
    });
    assert.equal(res.status, 201);
    const { incident } = (await res.json()) as { incident: { incident_id: string } };
    const closed = (await snapshotOf(await fetch(`${base}/api/snapshot`))).logistics.network.roads.find((r) => r.edge_id === road.edge_id);
    assert.equal(closed?.status, 'closed');
    const resolved = await fetch(`${base}/api/incidents/${incident.incident_id}/resolve`, { method: 'POST', headers: auth });
    assert.equal(resolved.status, 200);
    const reopened = (await snapshotOf(await fetch(`${base}/api/snapshot`))).logistics.network.roads.find((r) => r.edge_id === road.edge_id);
    assert.equal(reopened?.status, 'open');
  });

  it('plans, then handles trip decisions, breakdowns and delivery corrections (Agents 5–7)', async () => {
    const res = await fetch(`${base}/api/plan`, { method: 'POST', headers: auth });
    assert.equal(res.status, 200);
    const { plan } = (await res.json()) as { plan: { plan_id: string; trip_ids: string[]; explanation: string } };
    assert.match(plan.plan_id, /^PLN-\d{4}$/);
    assert.ok(plan.explanation.length > 0);

    const snap = await snapshotOf(await fetch(`${base}/api/snapshot`));
    assert.ok(snap.logistics.plans.some((p) => p.plan_id === plan.plan_id));
    assert.ok(Array.isArray(snap.logistics.coordinator.escalations));
    assert.ok(['savings-2opt', 'or-tools'].some((s) => snap.logistics.settings.solver.includes(s)));

    assert.equal((await fetch(`${base}/api/trips/bad-id/approve`, { method: 'POST', headers: auth })).status, 400);
    const missing = await fetch(`${base}/api/trips/TRP-9999/approve`, { method: 'POST', headers: auth });
    assert.equal(missing.status, 404);
    assert.equal((await errorOf(missing)).error.code, 'not_found');
    assert.equal((await fetch(`${base}/api/trips/TRP-9999/reject`, { method: 'POST', headers: auth, body: JSON.stringify({}) })).status, 400);
    assert.equal((await fetch(`${base}/api/trips/TRP-0001/approve`, { method: 'POST' })).status, 401);

    // The unit-test region has no depot or fleet; breakdown and repair behaviour is covered in coordinator.test.ts.
    assert.equal((await fetch(`${base}/api/vehicles/V-TRK-99/breakdown`, { method: 'POST', headers: auth })).status, 404);
    assert.equal((await fetch(`${base}/api/vehicles/truck-1/repair`, { method: 'POST', headers: auth })).status, 400);

    const short = await fetch(`${base}/api/deliveries/DLV-9999/short`, { method: 'POST', headers: auth, body: JSON.stringify({ received: 1, note: 'x' }) });
    assert.equal(short.status, 404);
    assert.equal((await fetch(`${base}/api/deliveries/DLV-0001/short`, { method: 'POST', headers: auth, body: JSON.stringify({ received: -1 }) })).status, 400);
  });

  it('returns JSON 404s for unknown API routes', async () => {
    const res = await fetch(`${base}/api/nope`);
    assert.equal(res.status, 404);
    assert.equal((await errorOf(res)).error.code, 'not_found');
  });
});

describe('operator auth disabled', () => {
  it('returns 503 for mutations when no OPERATOR_TOKEN is configured', async () => {
    const config = loadConfig({ NODE_ENV: 'test', DEFAULT_REGION: 'test-region' });
    const container = buildContainer(config, silentLogger, {
      regions: new RegionRegistry([TEST_REGION]),
      liveWeather: new ScriptedWeatherProvider(),
      feeds: [],
      solver: new SavingsSolver(),
      autoPlan: false,
    });
    const app = createApp({ operations: container.operations, stream: container.stream, logger: silentLogger, corsOrigins: [], operatorToken: undefined });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/weather/scan`, {
      method: 'POST',
      headers: { authorization: 'Bearer anything-at-all-here' },
    });
    assert.equal(res.status, 503);
    container.stream.close();
    server.close();
  });
});
