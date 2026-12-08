import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BriefingService } from '../src/agents/weather/briefing.ts';
import { WeatherHazardAgent } from '../src/agents/weather/weatherAgent.ts';
import { EventBus } from '../src/core/eventBus.ts';
import type { EventType } from '../src/core/events.ts';
import { silentLogger } from '../src/core/logger.ts';
import { SourceHealth } from '../src/core/sourceHealth.ts';
import { UpstreamError } from '../src/lib/http.ts';
import type { HazardFeed } from '../src/providers/types.ts';
import { SimulatedRiverProvider, SimulatedWeatherProvider, SimulationState } from '../src/providers/weather/simulation.ts';
import { ScriptedWeatherProvider, SITE_A, TEST_REGION, calmRiver, emptyFeed, fixedClock, observation } from './helpers.ts';

function setup(options: { fallback?: ScriptedWeatherProvider; feeds?: HazardFeed[] } = {}) {
  const bus = new EventBus({ logger: silentLogger });
  const published: EventType[] = [];
  bus.subscribe('*', (e) => void published.push(e.type));
  const primary = new ScriptedWeatherProvider();
  const sim = new SimulationState(42);
  const health = new SourceHealth(fixedClock);
  const agent = new WeatherHazardAgent({
    bus,
    logger: silentLogger,
    health,
    now: fixedClock,
    briefing: new BriefingService({ gemini: null, logger: silentLogger, now: fixedClock }),
    live: { weather: primary, fallbackWeather: options.fallback ?? null, river: calmRiver, feeds: options.feeds ?? [emptyFeed] },
    simulation: { weather: new SimulatedWeatherProvider(sim, fixedClock), river: new SimulatedRiverProvider(sim, fixedClock) },
  });
  const scan = (mode: 'live' | 'simulation' = 'live') => agent.scan({ region: TEST_REGION, mode, trigger: 'manual' });
  return { agent, bus, published, primary, sim, scan, health };
}

const heavyAtA = (sites: typeof TEST_REGION.sites) => sites.map((s) => observation(s, s.site_id === SITE_A.site_id ? { rain_next_24h_mm: 90 } : {}));

describe('WeatherHazardAgent', () => {
  it('assesses every site and reports an ok run', async () => {
    const { scan, agent } = setup();
    const run = await scan();
    assert.equal(run.status, 'ok');
    assert.equal(run.sites_assessed, TEST_REGION.sites.length);
    assert.equal(
      agent.state()?.assessments.every((a) => a.level === 'normal'),
      true,
    );
  });

  it('publishes risk-change and alert events when a site escalates', async () => {
    const { scan, primary, published, agent } = setup();
    await scan();
    primary.next = heavyAtA;
    const run = await scan();
    assert.equal(run.changes, 1);
    assert.ok(published.includes('hazard.risk_changed'));
    assert.ok(published.includes('hazard.alert_raised'));
    assert.equal(agent.state()?.alerts[0]?.site_id, SITE_A.site_id);
  });

  it('falls back to the secondary provider and marks the run degraded', async () => {
    const fallback = new ScriptedWeatherProvider();
    const { scan, primary, agent } = setup({ fallback });
    primary.fail = new UpstreamError('primary', 'HTTP 503', 503);
    const run = await scan();
    assert.equal(run.status, 'degraded');
    assert.equal(fallback.calls, 1);
    assert.match(run.notes.join(' '), /fallback/);
    assert.equal(agent.state()?.assessments[0]?.data_quality, 'fallback');
  });

  it('keeps last known levels (stale) when every weather source fails', async () => {
    const { scan, primary, agent } = setup();
    primary.next = heavyAtA;
    await scan();
    primary.fail = new UpstreamError('primary', 'request timed out');
    const run = await scan();
    assert.equal(run.status, 'failed');
    const a = agent.state()?.assessments.find((x) => x.site_id === SITE_A.site_id);
    assert.equal(a?.level, 'warning');
    assert.equal(a?.data_quality, 'stale');
  });

  it('shares one upstream call between concurrent scans of the same context', async () => {
    const { scan, primary } = setup();
    const [a, b] = await Promise.all([scan(), scan()]);
    assert.equal(a.run_id, b.run_id);
    assert.equal(primary.calls, 1);
  });

  it('does not call real-world feeds in simulation mode', async () => {
    let feedCalls = 0;
    const countingFeed: HazardFeed = { id: 'usgs', label: 'counting', fetchEvents: async () => (feedCalls++, []) };
    const { scan, primary, sim, agent } = setup({ feeds: [countingFeed] });
    sim.add('cloudburst', SITE_A.site_id);
    await scan('simulation');
    assert.equal(primary.calls, 0);
    assert.equal(feedCalls, 0);
    assert.equal(agent.state()?.assessments.find((a) => a.site_id === SITE_A.site_id)?.level, 'severe');
  });

  it('publishes a nearby disaster-feed event once, not on every scan', async () => {
    const feed: HazardFeed = {
      id: 'gdacs',
      label: 'test feed',
      fetchEvents: async () => [
        {
          hazard_id: 'gdacs:FL:9',
          source: 'gdacs',
          type: 'flood',
          title: 'Flood nearby',
          alert_level: 'orange',
          magnitude: null,
          lat: 17.5,
          lng: 78.5,
          occurred_at: fixedClock().toISOString(),
          url: null,
        },
      ],
    };
    const { scan, published, agent } = setup({ feeds: [feed] });
    await scan();
    await scan();
    assert.equal(published.filter((t) => t === 'hazard.feed_event').length, 1);
    assert.equal(agent.state()?.assessments[0]?.level, 'warning');
  });

  it('produces a briefing after the first scan and only regenerates on change', async () => {
    const { scan, agent, published, primary } = setup();
    await scan();
    await agent.flushBriefing();
    assert.match(agent.state()?.briefing?.headline ?? '', /normal/);
    await scan();
    await agent.flushBriefing();
    assert.equal(published.filter((t) => t === 'hazard.briefing_updated').length, 1);
    primary.next = heavyAtA;
    await scan();
    await agent.flushBriefing();
    assert.match(agent.state()?.briefing?.headline ?? '', /Warning/);
  });

  it('records outcomes in source health', async () => {
    const { scan, health, primary } = setup();
    health.register('open-meteo', 'Scripted', 'weather');
    primary.fail = new UpstreamError('open-meteo', 'HTTP 500', 500);
    await scan();
    const status = health.list().find((s) => s.id === 'open-meteo');
    assert.equal(status?.state, 'error');
    assert.equal(status?.failures, 1);
  });
});
