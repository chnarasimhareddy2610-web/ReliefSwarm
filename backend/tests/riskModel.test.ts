import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assessSite, bandScore, classify, feedFactor, imdCategory, THRESHOLDS } from '../src/agents/weather/riskModel.ts';
import type { HazardFeedEvent, RiverObservation } from '../src/domain/types.ts';
import { NOW, SITE_A, observation } from './helpers.ts';

const assess = (overrides: Parameters<typeof observation>[1] = {}, extra: Partial<Parameters<typeof assessSite>[0]> = {}) =>
  assessSite({ site: SITE_A, observation: observation(SITE_A, overrides), river: null, feedEvents: [], regionMedianElevation: null, now: NOW, ...extra });

describe('classify / IMD thresholds', () => {
  it('maps 24 h rainfall onto IMD classes at the exact boundaries', () => {
    assert.equal(classify(15.5, THRESHOLDS.rain24h), 'normal');
    assert.equal(classify(15.6, THRESHOLDS.rain24h), 'watch');
    assert.equal(classify(64.5, THRESHOLDS.rain24h), 'warning');
    assert.equal(classify(115.6, THRESHOLDS.rain24h), 'severe');
    assert.equal(imdCategory(70), 'heavy');
    assert.equal(imdCategory(0), 'no rain');
    assert.equal(imdCategory(250), 'extremely heavy');
  });

  it('scores inside the band of the level, so scores and levels agree', () => {
    assert.equal(bandScore(0, THRESHOLDS.rain24h), 0);
    assert.equal(bandScore(64.5, THRESHOLDS.rain24h), 50);
    const severe = bandScore(200, THRESHOLDS.rain24h);
    assert.ok(severe >= 75 && severe <= 99);
    assert.equal(bandScore(1, THRESHOLDS.riverRatio), 0, 'normal flow (ratio 1) scores zero');
  });
});

describe('assessSite', () => {
  it('reports calm weather as normal with every factor explained', () => {
    const result = assess();
    assert.equal(result.level, 'normal');
    assert.ok(result.factors.length >= 4);
    assert.ok(result.factors.every((f) => f.detail.length > 10));
  });

  it('takes the worst factor: a cloudburst intensity alone makes the site severe', () => {
    const result = assess({ max_hourly_next_6h_mm: 60, rain_next_24h_mm: 30 });
    assert.equal(result.level, 'severe');
    assert.ok(result.score >= 75);
    assert.equal(result.factors.find((f) => f.code === 'rain_intensity')?.level, 'severe');
  });

  it('never reports a site without weather data as normal', () => {
    const result = assessSite({ site: SITE_A, observation: null, river: null, feedEvents: [], regionMedianElevation: null, now: NOW });
    assert.equal(result.level, 'unknown');
  });

  it('still reports known bad news when weather data is missing', () => {
    const river: RiverObservation = {
      site_id: SITE_A.site_id,
      provider: 'open-meteo-flood',
      fetched_at: NOW.toISOString(),
      discharge_today_m3s: 50,
      discharge_forecast_max_m3s: 150,
      baseline_m3s: 50,
    };
    const result = assessSite({ site: SITE_A, observation: null, river, feedEvents: [], regionMedianElevation: null, now: NOW });
    assert.equal(result.level, 'warning');
  });

  it('ignores river ratios on streams too small for the model to resolve', () => {
    const river: RiverObservation = {
      site_id: SITE_A.site_id,
      provider: 'open-meteo-flood',
      fetched_at: NOW.toISOString(),
      discharge_today_m3s: 1,
      discharge_forecast_max_m3s: 4,
      baseline_m3s: 1,
    };
    const result = assess({}, { river });
    assert.equal(
      result.factors.some((f) => f.code === 'river_rise'),
      false,
    );
  });

  it('raises rain risk one level for low-lying sites, but not on a dry day', () => {
    const wet = assess({ rain_next_24h_mm: 30, elevation_m: 480 }, { regionMedianElevation: 500 });
    assert.equal(wet.level, 'warning');
    assert.equal(wet.factors.find((f) => f.code === 'low_lying')?.level, 'warning');

    const dry = assess({ elevation_m: 480 }, { regionMedianElevation: 500 });
    assert.equal(dry.level, 'normal');
  });

  it('does not escalate beyond severe', () => {
    const result = assess({ rain_next_24h_mm: 300, elevation_m: 400 }, { regionMedianElevation: 500 });
    assert.equal(result.level, 'severe');
    assert.doesNotMatch(result.factors.find((f) => f.code === 'low_lying')?.detail ?? '', /raised one level/);
  });
});

describe('feedFactor', () => {
  const flood = (overrides: Partial<HazardFeedEvent> = {}): HazardFeedEvent => ({
    hazard_id: 'gdacs:FL:1',
    source: 'gdacs',
    type: 'flood',
    title: 'Flood in test basin',
    alert_level: 'orange',
    magnitude: null,
    lat: SITE_A.lat + 0.5,
    lng: SITE_A.lng,
    occurred_at: NOW.toISOString(),
    url: null,
    ...overrides,
  });

  it('maps GDACS alert colours onto levels within the radius', () => {
    assert.equal(feedFactor(SITE_A, [flood()], NOW)?.level, 'warning');
    assert.equal(feedFactor(SITE_A, [flood({ alert_level: 'red' })], NOW)?.level, 'severe');
  });

  it('ignores events outside the radius', () => {
    assert.equal(feedFactor(SITE_A, [flood({ lat: SITE_A.lat + 5 })], NOW), null);
  });

  it('only counts recent, strong earthquakes', () => {
    const quake = flood({ type: 'earthquake', source: 'usgs', alert_level: null, magnitude: 6.2 });
    assert.equal(feedFactor(SITE_A, [quake], NOW)?.level, 'warning');
    const old = { ...quake, occurred_at: new Date(NOW.getTime() - 96 * 3_600_000).toISOString() };
    assert.equal(feedFactor(SITE_A, [old], NOW), null);
    assert.equal(feedFactor(SITE_A, [{ ...quake, magnitude: 4.6 }], NOW), null);
  });
});
