import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fetchJson, mapWithConcurrency, UpstreamError } from '../src/lib/http.ts';
import { GdacsFeed, parseGdacs } from '../src/providers/hazards/gdacs.ts';
import { parseUsgs } from '../src/providers/hazards/usgs.ts';
import { parseGoogleWeather } from '../src/providers/weather/googleWeather.ts';
import { summariseHourly } from '../src/providers/weather/hourly.ts';
import { OpenMeteoFloodProvider, OpenMeteoWeatherProvider, parseForecastResponse } from '../src/providers/weather/openMeteo.ts';
import { parseOpenWeatherMap } from '../src/providers/weather/openWeatherMap.ts';
import { NOW, SITE_A, SITE_B, fixedClock, hourlySeries, stubFetch } from './helpers.ts';

/** Open-Meteo style location: 24 past + 24 future hours, UTC timestamps without "Z". */
function openMeteoLocation(past: number[], future: number[], extra: Record<string, unknown> = {}) {
  const start = new Date(NOW.getTime() - 23 * 3_600_000);
  const times = [...past, ...future].map((_, i) => new Date(start.getTime() + i * 3_600_000).toISOString().slice(0, 16));
  return {
    latitude: 17.4,
    longitude: 78.45,
    elevation: 505,
    current: { time: NOW.toISOString().slice(0, 16), weather_code: 63, wind_gusts_10m: 40.5 },
    hourly: { time: times, precipitation: [...past, ...future], precipitation_probability: times.map(() => 50) },
    ...extra,
  };
}

describe('summariseHourly', () => {
  it('splits observed from forecast hours at "now" and sums each window', () => {
    const start = new Date(NOW.getTime() - 24 * 3_600_000);
    const series = hourlySeries(start, [...Array(24).fill(1), 10, 30, 5, ...Array(21).fill(0)]);
    const s = summariseHourly(series, NOW);
    assert.equal(s.rain_past_24h_mm, 24);
    assert.equal(s.rain_last_hour_mm, 1);
    assert.equal(s.rain_next_6h_mm, 45);
    assert.equal(s.max_hourly_next_6h_mm, 30);
    assert.equal(s.rain_next_24h_mm, 45);
  });

  it('returns nulls rather than zeros when there is no data', () => {
    const s = summariseHourly([], NOW);
    assert.equal(s.rain_next_24h_mm, null);
    assert.equal(s.rain_past_24h_mm, null);
  });
});

describe('Open-Meteo', () => {
  it('parses a batched multi-location forecast in site order', () => {
    const raw = [openMeteoLocation(Array(24).fill(0), Array(24).fill(2)), openMeteoLocation(Array(24).fill(1), Array(24).fill(0))];
    const [a, b] = parseForecastResponse(raw, [SITE_A, SITE_B], NOW);
    assert.equal(a?.site_id, SITE_A.site_id);
    assert.equal(a?.rain_next_24h_mm, 48);
    assert.equal(a?.condition, 'Moderate rain');
    assert.equal(a?.elevation_m, 505);
    assert.equal(b?.rain_past_24h_mm, 24);
    assert.equal(a?.hourly.length, 48);
  });

  it('accepts the single-object response used for one location', () => {
    const [a] = parseForecastResponse(openMeteoLocation(Array(24).fill(0), Array(24).fill(0)), [SITE_A], NOW);
    assert.equal(a?.rain_next_24h_mm, 0);
  });

  it('rejects a response whose location count does not match', () => {
    assert.throws(() => parseForecastResponse([openMeteoLocation([], [])], [SITE_A, SITE_B], NOW), UpstreamError);
  });

  it('batches every site into ONE request', async () => {
    const fetchImpl = stubFetch({
      'api.open-meteo.com': [openMeteoLocation(Array(24).fill(0), Array(24).fill(0)), openMeteoLocation(Array(24).fill(0), Array(24).fill(0))],
    });
    await new OpenMeteoWeatherProvider({ fetchImpl, now: fixedClock }).fetchObservations([SITE_A, SITE_B]);
    assert.equal(fetchImpl.urls.length, 1);
    assert.match(fetchImpl.urls[0]!, /latitude=17\.4000%2C17\.4100/);
  });

  it('computes river baseline from past days and the forecast peak from today onward', async () => {
    const daily = {
      time: ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'],
      river_discharge: [10, 10, 10, 12, 30, 25],
    };
    const fetchImpl = stubFetch({ 'flood-api.open-meteo.com': { daily } });
    const [r] = await new OpenMeteoFloodProvider({ fetchImpl, now: fixedClock }).fetchRiver([SITE_A]);
    assert.equal(r?.baseline_m3s, 10);
    assert.equal(r?.discharge_today_m3s, 12);
    assert.equal(r?.discharge_forecast_max_m3s, 30);
  });
});

describe('Google Weather API parser', () => {
  it('reads current conditions, 24 h history and the hourly forecast', () => {
    const current = {
      currentTime: NOW.toISOString(),
      weatherCondition: { description: { text: 'Heavy rain' }, type: 'HEAVY_RAIN' },
      precipitation: { probability: { percent: 90 }, qpf: { quantity: 12, unit: 'MILLIMETERS' } },
      wind: { gust: { value: 70, unit: 'KILOMETERS_PER_HOUR' } },
      currentConditionsHistory: { qpf: { quantity: 55, unit: 'MILLIMETERS' } },
    };
    const forecast = {
      forecastHours: Array.from({ length: 24 }, (_, i) => ({
        interval: { startTime: new Date(NOW.getTime() + i * 3_600_000).toISOString(), endTime: new Date(NOW.getTime() + (i + 1) * 3_600_000).toISOString() },
        precipitation: { qpf: { quantity: i < 3 ? 25 : 0 }, probability: { percent: 80 } },
      })),
    };
    const obs = parseGoogleWeather(SITE_A, current, forecast, NOW);
    assert.equal(obs.provider, 'google-weather');
    assert.equal(obs.rain_past_24h_mm, 55);
    assert.equal(obs.rain_next_24h_mm, 75);
    assert.equal(obs.max_hourly_next_6h_mm, 25);
    assert.equal(obs.wind_gust_kmh, 70);
    assert.equal(obs.condition, 'Heavy rain');
  });
});

describe('OpenWeatherMap parser', () => {
  it('splits 3-hour blocks into hours ending at dt and converts gusts from m/s', () => {
    const dt = NOW.getTime() / 1000;
    const current = { dt, rain: { '1h': 2 }, wind: { speed: 5, gust: 20 }, weather: [{ description: 'moderate rain' }] };
    const forecast = {
      list: [
        { dt: dt + 3 * 3600, pop: 0.9, rain: { '3h': 9 } },
        { dt: dt + 6 * 3600, pop: 0.2 },
      ],
    };
    const obs = parseOpenWeatherMap(SITE_A, current, forecast, NOW);
    assert.equal(obs.wind_gust_kmh, 72);
    assert.equal(obs.rain_next_6h_mm, 9);
    assert.equal(obs.max_hourly_next_6h_mm, 3);
    assert.equal(obs.rain_past_24h_mm, null, 'free tier has no history; never invented');
    assert.equal(obs.precip_probability_max_24h, 90);
  });
});

describe('disaster feeds', () => {
  const gdacsFeature = (props: Record<string, unknown>) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [78.5, 17.5] },
    properties: {
      eventtype: 'FL',
      eventid: 101,
      name: 'Flood in Telangana',
      alertlevel: 'Orange',
      fromdate: '2026-12-06T00:00:00',
      todate: '2026-12-08T00:00:00',
      url: { report: 'https://www.gdacs.org/report' },
      ...props,
    },
  });

  it('parses GDACS events and drops stale, unknown-type and malformed ones', () => {
    const events = parseGdacs(
      {
        features: [
          gdacsFeature({}),
          gdacsFeature({ eventid: 102, todate: '2026-11-01T00:00:00' }),
          gdacsFeature({ eventid: 103, eventtype: 'DR' }),
          { broken: true },
        ],
      },
      NOW,
    );
    assert.equal(events.length, 1);
    assert.deepEqual(
      { id: events[0]?.hazard_id, type: events[0]?.type, level: events[0]?.alert_level, lat: events[0]?.lat },
      { id: 'gdacs:FL:101', type: 'flood', level: 'orange', lat: 17.5 },
    );
  });

  it('treats an empty GDACS body as "no events" rather than an error', async () => {
    const fetchImpl = stubFetch({ 'gdacs.org': () => new Response('', { status: 200 }) });
    assert.deepEqual(await new GdacsFeed({ fetchImpl, now: fixedClock }).fetchEvents(), []);
  });

  it('parses USGS earthquakes', () => {
    const [quake] = parseUsgs({
      features: [
        {
          id: 'us7000abcd',
          geometry: { coordinates: [78.6, 17.3, 10] },
          properties: { mag: 5.4, place: 'near Test', title: 'M 5.4 - near Test', time: NOW.getTime(), url: 'https://earthquake.usgs.gov/x', alert: 'yellow' },
        },
      ],
    });
    assert.equal(quake?.magnitude, 5.4);
    assert.equal(quake?.alert_level, 'orange');
    assert.equal(quake?.lng, 78.6);
  });
});

describe('fetchJson', () => {
  it('reports HTTP failures without leaking the URL (which may hold a key)', async () => {
    const fetchImpl = stubFetch({});
    await assert.rejects(
      fetchJson('https://api.example.com/x?appid=SECRET123', { upstream: 'example', fetchImpl }),
      (error: Error) => error instanceof UpstreamError && error.message === 'example: HTTP 404' && !error.message.includes('SECRET'),
    );
  });

  it('times out slow upstreams', async () => {
    const slow = (_url: string | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
    await assert.rejects(fetchJson('https://slow.example', { upstream: 'slow', fetchImpl: slow, timeoutMs: 20 }), /request timed out/);
  });

  it('mapWithConcurrency keeps order and respects the limit', async () => {
    let active = 0;
    let peak = 0;
    const out = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return n * 10;
    });
    assert.deepEqual(out, [10, 20, 30, 40, 50]);
    assert.equal(peak, 2);
  });
});
