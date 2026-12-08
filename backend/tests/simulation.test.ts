import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assessSite } from '../src/agents/weather/riskModel.ts';
import { SimulatedRiverProvider, SimulatedWeatherProvider, SimulationState } from '../src/providers/weather/simulation.ts';
import { NOW, SITE_A, SITE_B, SITE_FAR, TEST_REGION, fixedClock } from './helpers.ts';

const sites = TEST_REGION.sites;

async function levelsWith(setup: (state: SimulationState) => void) {
  const state = new SimulationState(42);
  setup(state);
  const weather = await new SimulatedWeatherProvider(state, fixedClock).fetchObservations(sites);
  const river = await new SimulatedRiverProvider(state, fixedClock).fetchRiver(sites);
  return Object.fromEntries(
    sites.map((site) => [
      site.site_id,
      assessSite({
        site,
        observation: weather.find((o) => o.site_id === site.site_id) ?? null,
        river: river.find((r) => r.site_id === site.site_id) ?? null,
        feedEvents: [],
        regionMedianElevation: null,
        now: NOW,
      }).level,
    ]),
  );
}

describe('simulation provider', () => {
  it('is deterministic for the same seed', async () => {
    const a = await new SimulatedWeatherProvider(new SimulationState(42), fixedClock).fetchObservations(sites);
    const b = await new SimulatedWeatherProvider(new SimulationState(42), fixedClock).fetchObservations(sites);
    assert.deepEqual(a, b);
    const c = await new SimulatedWeatherProvider(new SimulationState(7), fixedClock).fetchObservations(sites);
    assert.notDeepEqual(
      a.map((o) => o.hourly),
      c.map((o) => o.hourly),
    );
  });

  it('baseline weather is calm everywhere', async () => {
    const levels = await levelsWith(() => {});
    assert.ok(
      Object.values(levels).every((l) => l === 'normal'),
      JSON.stringify(levels),
    );
  });

  it('a cloudburst is severe at the target and fades with distance', async () => {
    const levels = await levelsWith((s) => s.add('cloudburst', SITE_A.site_id, NOW));
    assert.equal(levels[SITE_A.site_id], 'severe');
    assert.notEqual(levels[SITE_B.site_id], 'normal', '1.5 km away is still affected');
    assert.equal(levels[SITE_FAR.site_id], 'normal', '40 km away is unaffected');
  });

  it('a region-wide cyclone affects every site, and clearing restores calm', async () => {
    const levels = await levelsWith((s) => s.add('cyclone', null, NOW));
    assert.ok(Object.values(levels).every((l) => l === 'severe'));
    const cleared = await levelsWith((s) => {
      s.add('cyclone', null, NOW);
      s.clear();
    });
    assert.ok(Object.values(cleared).every((l) => l === 'normal'));
  });

  it('a river surge raises river risk without rain', async () => {
    const levels = await levelsWith((s) => s.add('river_surge', SITE_A.site_id, NOW));
    assert.equal(levels[SITE_A.site_id], 'warning');
  });

  it('caps the number of active conditions', () => {
    const state = new SimulationState(1);
    for (let i = 0; i < 15; i++) state.add('heavy_rain', null, NOW);
    assert.equal(state.conditions.length, 10);
  });
});
