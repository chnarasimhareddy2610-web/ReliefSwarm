import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { haversineKm } from '../src/lib/geo.ts';
import { datasetToSites, parseReliefAidDataset } from '../src/regions/reliefAidDataset.ts';
import { createDefaultRegistry } from '../src/regions/registry.ts';

describe('region registry', () => {
  const registry = createDefaultRegistry();

  it('loads the synthetic Hyderabad region and the Kartal dataset region', () => {
    assert.deepEqual(
      registry.list().map((r) => r.region_id),
      ['hyderabad', 'kartal'],
    );
  });

  it('converts the 13 Kartal dataset nodes into a depot plus 12 shelters with demand', () => {
    const kartal = registry.require('kartal');
    assert.equal(kartal.sites.length, 13);
    assert.equal(kartal.sites[0]?.kind, 'depot');
    assert.equal(kartal.sites.filter((s) => s.kind === 'shelter').length, 12);
    assert.equal(kartal.sites.find((s) => s.site_id === 'KTL-SHL-05')?.demand, 14719);
    assert.equal(kartal.georeference, 'approximate');
  });

  it('places Kartal shelters at the distances the dataset specifies', () => {
    const kartal = registry.require('kartal');
    const depot = kartal.sites[0]!;
    const shelter3 = kartal.sites.find((s) => s.site_id === 'KTL-SHL-03')!;
    const expectedKm = Math.hypot(-6937.1, -1020.2) / 1000; // offsets from the dataset
    assert.ok(Math.abs(haversineKm(depot, shelter3) - expectedKm) < 0.05);
  });

  it('has unique site ids and valid coordinates in every region', () => {
    for (const region of registry.list()) {
      const ids = region.sites.map((s) => s.site_id);
      assert.equal(new Set(ids).size, ids.length, region.region_id);
      for (const s of region.sites) {
        assert.ok(Math.abs(s.lat) <= 90 && Math.abs(s.lng) <= 180);
        assert.match(s.site_id, /^[A-Z]{3}-[A-Z]{3}-\d{2}$/);
      }
    }
  });

  it('rejects a malformed dataset file', () => {
    assert.throws(() => parseReliefAidDataset({ Name: 'x', Node_info: { a: { demand: -1 } } }));
  });

  it('datasetToSites is pure and ordered by node number', () => {
    const dataset = parseReliefAidDataset({
      Name: 'mini',
      Number_of_nodes: 3,
      Vehicle_capacity: 10,
      Number_of_vehicles: 1,
      Node_info: { '10': { demand: 5, coordinates: [0, 0] }, '0': { demand: 0, coordinates: [0, 0] }, '2': { demand: 3, coordinates: [1000, 0] } },
    });
    const ids = datasetToSites(dataset, { lat: 0, lng: 0 }, 'MIN').map((s) => s.site_id);
    assert.deepEqual(ids, ['MIN-DEP-00', 'MIN-SHL-02', 'MIN-SHL-10']);
  });
});

describe('loadConfig', () => {
  it('applies safe defaults', () => {
    const config = loadConfig({});
    assert.equal(config.weatherMode, 'live');
    assert.equal(config.weatherProvider, 'open-meteo');
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.operatorToken, undefined);
  });

  it('treats empty keys as unset', () => {
    const config = loadConfig({ GEMINI_API_KEY: '', GOOGLE_MAPS_SERVER_KEY: '  ' });
    assert.equal(config.gemini.apiKey, undefined);
    assert.equal(config.googleMapsServerKey, undefined);
  });

  it('rejects weak operator tokens and out-of-range values', () => {
    assert.throws(() => loadConfig({ OPERATOR_TOKEN: 'short' }), /OPERATOR_TOKEN/);
    assert.throws(() => loadConfig({ WEATHER_POLL_INTERVAL_S: '5' }), /WEATHER_POLL_INTERVAL_S/);
    assert.throws(() => loadConfig({ WEATHER_MODE: 'chaos' }), /WEATHER_MODE/);
  });
});
