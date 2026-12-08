import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { SavingsSolver } from '../src/agents/fleet/solvers.ts';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { buildContainer, type Container } from '../src/container.ts';
import { silentLogger } from '../src/core/logger.ts';
import { AuditLog, type AuditEntry } from '../src/http/audit.ts';
import { RegionRegistry } from '../src/regions/registry.ts';
import { ScriptedWeatherProvider, TEST_REGION, emptyFeed, fixedClock, stubFetch } from './helpers.ts';

const SHARED = 'shared-operator-code-0123456789';
const ASHA = 'asha-personal-code-0123456789';
const RAVI = 'ravi-personal-code-0123456789';

describe('operator identities (config)', () => {
  it('parses named codes and rejects malformed ones', () => {
    const config = loadConfig({ NODE_ENV: 'test', OPERATOR_TOKENS: ` Asha:${ASHA} , ravi:${RAVI}` });
    assert.deepEqual(config.operatorTokens, { asha: ASHA, ravi: RAVI });
    assert.deepEqual(loadConfig({ NODE_ENV: 'test' }).operatorTokens, {});
    assert.throws(() => loadConfig({ NODE_ENV: 'test', OPERATOR_TOKENS: 'asha:short' }), /OPERATOR_TOKENS/);
    assert.throws(() => loadConfig({ NODE_ENV: 'test', OPERATOR_TOKENS: `asha:${ASHA},asha:${RAVI}` }), /OPERATOR_TOKENS/);
    assert.throws(() => loadConfig({ NODE_ENV: 'test', OPERATOR_TOKENS: ASHA }), /OPERATOR_TOKENS/);
  });
});

describe('AuditLog', () => {
  it('keeps the newest entries first and stays bounded', () => {
    const log = new AuditLog(3, () => new Date('2026-01-01T00:00:00Z'));
    for (let i = 0; i < 5; i++) log.record({ operator: 'asha', action: `a${i}`, target: null, status: 200, outcome: 'ok' });
    assert.deepEqual(
      log.list().map((e) => e.action),
      ['a4', 'a3', 'a2'],
    );
    assert.equal(log.list()[0]?.seq, 5);
  });
});

describe('HTTP audit trail', () => {
  let server: Server;
  let base: string;
  let container: Container;
  const audit = new AuditLog();
  const as = (code: string) => ({ authorization: `Bearer ${code}`, 'content-type': 'application/json' });

  before(async () => {
    const config = loadConfig({ NODE_ENV: 'test', DEFAULT_REGION: 'test-region' });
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
      corsOrigins: [],
      operatorToken: SHARED,
      operatorTokens: { asha: ASHA, ravi: RAVI },
      audit,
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

  it('tells each operator who they are signed in as (shared code still works)', async () => {
    for (const [code, name] of [
      [ASHA, 'asha'],
      [RAVI, 'ravi'],
      [SHARED, 'operator'],
    ] as const) {
      const res = await fetch(`${base}/api/auth/check`, { headers: as(code) });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { operator: name });
    }
    assert.equal((await fetch(`${base}/api/auth/check`, { headers: as('wrong-code-0123456789') })).status, 401);
  });

  it('records who did what, to which item, and how it ended — never the code itself', async () => {
    await fetch(`${base}/api/incidents/INC-9999/resolve`, { method: 'POST', headers: as(RAVI) });
    await fetch(`${base}/api/weather/scan`, { method: 'POST', headers: as(ASHA) });
    await fetch(`${base}/api/weather/scan`, { method: 'POST', headers: as('not-a-real-code-0123456') });

    const res = await fetch(`${base}/api/audit`, { headers: as(ASHA) });
    assert.equal(res.status, 200);
    const { entries } = (await res.json()) as { entries: AuditEntry[] };
    const [failed, scan, resolve] = entries;
    assert.deepEqual([failed?.operator, failed?.action, failed?.outcome, failed?.status], ['(invalid code)', 'Ran weather scan', 'rejected', 401]);
    assert.deepEqual([scan?.operator, scan?.action, scan?.outcome], ['asha', 'Ran weather scan', 'ok']);
    assert.deepEqual([resolve?.operator, resolve?.action, resolve?.target], ['ravi', 'Resolved incident', 'INC-9999']);
    assert.ok(!JSON.stringify(entries).includes(ASHA) && !JSON.stringify(entries).includes(RAVI));
  });

  it('does not show the audit trail without a valid code', async () => {
    assert.equal((await fetch(`${base}/api/audit`)).status, 401);
  });
});
