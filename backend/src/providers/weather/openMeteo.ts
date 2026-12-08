import { z } from 'zod';
import type { HourlyPrecip, RiverObservation, Site, WeatherObservation } from '../../domain/types.ts';
import { fetchJson, UpstreamError, type FetchLike } from '../../lib/http.ts';
import { round } from '../../lib/geo.ts';
import type { RiverProvider, WeatherProvider } from '../types.ts';
import { describeWmoCode, summariseHourly } from './hourly.ts';

/** Open-Meteo returns UTC timestamps without a zone suffix when timezone=UTC. */
const asUtc = (t: string) => (t.endsWith('Z') ? t : `${t}Z`);
const nullableNumber = z.number().nullable().optional();

const ForecastLocationSchema = z.object({
  elevation: z.number().nullable().optional(),
  current: z.object({
    time: z.string(),
    weather_code: nullableNumber,
    wind_gusts_10m: nullableNumber,
  }),
  hourly: z.object({
    time: z.array(z.string()),
    precipitation: z.array(z.number().nullable()),
    precipitation_probability: z.array(z.number().nullable()).optional(),
  }),
});

const FloodLocationSchema = z.object({
  daily: z.object({
    time: z.array(z.string()),
    river_discharge: z.array(z.number().nullable()),
  }),
});

/** Multi-location requests return an array; single-location requests return an object. */
function asLocationArray(raw: unknown): unknown[] {
  return Array.isArray(raw) ? raw : [raw];
}

export function parseForecastResponse(raw: unknown, sites: Site[], fetchedAt: Date): WeatherObservation[] {
  const locations = asLocationArray(raw);
  if (locations.length !== sites.length) {
    throw new UpstreamError('open-meteo', `expected ${sites.length} locations, received ${locations.length}`);
  }
  return sites.map((site, index) => {
    const parsed = ForecastLocationSchema.safeParse(locations[index]);
    if (!parsed.success) throw new UpstreamError('open-meteo', `unexpected response shape for ${site.site_id}`);
    const { current, hourly, elevation } = parsed.data;
    const observedAt = new Date(asUtc(current.time));
    const series: HourlyPrecip[] = hourly.time.map((time, i) => ({
      time: asUtc(time),
      precip_mm: hourly.precipitation[i] ?? 0,
      probability_pct: hourly.precipitation_probability?.[i] ?? null,
    }));
    return {
      site_id: site.site_id,
      provider: 'open-meteo',
      observed_at: observedAt.toISOString(),
      fetched_at: fetchedAt.toISOString(),
      ...summariseHourly(series, observedAt),
      wind_gust_kmh: current.wind_gusts_10m ?? null,
      condition: describeWmoCode(current.weather_code),
      elevation_m: elevation ?? null,
      hourly: series,
    };
  });
}

/**
 * River discharge from the GloFAS model (≈5 km grid). The baseline is the mean
 * of the past seven days, so the ratio expresses "how much higher than this
 * week" rather than a climatological return period.
 */
export function parseFloodResponse(raw: unknown, sites: Site[], fetchedAt: Date): RiverObservation[] {
  const locations = asLocationArray(raw);
  const today = fetchedAt.toISOString().slice(0, 10);
  return sites.map((site, index) => {
    const parsed = FloodLocationSchema.safeParse(locations[index]);
    const base: RiverObservation = {
      site_id: site.site_id,
      provider: 'open-meteo-flood',
      fetched_at: fetchedAt.toISOString(),
      discharge_today_m3s: null,
      discharge_forecast_max_m3s: null,
      baseline_m3s: null,
    };
    if (!parsed.success) return base;
    const { time, river_discharge } = parsed.data.daily;
    const past: number[] = [];
    const ahead: number[] = [];
    let todayValue: number | null = null;
    for (const [i, day] of time.entries()) {
      const value = river_discharge[i];
      if (value === null || value === undefined) continue;
      if (day < today) past.push(value);
      else ahead.push(value);
      if (day === today) todayValue = value;
    }
    return {
      ...base,
      discharge_today_m3s: todayValue,
      discharge_forecast_max_m3s: ahead.length > 0 ? Math.max(...ahead) : null,
      baseline_m3s: past.length > 0 ? round(past.reduce((a, b) => a + b, 0) / past.length, 2) : null,
    };
  });
}

function coordinateParams(sites: Site[]): Record<string, string> {
  return {
    latitude: sites.map((s) => s.lat.toFixed(4)).join(','),
    longitude: sites.map((s) => s.lng.toFixed(4)).join(','),
  };
}

export interface OpenMeteoOptions {
  fetchImpl?: FetchLike;
  now?: () => Date;
  baseUrl?: string;
  floodBaseUrl?: string;
}

/** Free, keyless. All sites go out in ONE batched request per scan. */
export class OpenMeteoWeatherProvider implements WeatherProvider {
  readonly id = 'open-meteo' as const;
  readonly label = 'Open-Meteo forecast';
  readonly #options: OpenMeteoOptions;

  constructor(options: OpenMeteoOptions = {}) {
    this.#options = options;
  }

  async fetchObservations(sites: Site[]): Promise<WeatherObservation[]> {
    if (sites.length === 0) return [];
    const url = new URL(this.#options.baseUrl ?? 'https://api.open-meteo.com/v1/forecast');
    const params = {
      ...coordinateParams(sites),
      current: 'weather_code,wind_gusts_10m',
      hourly: 'precipitation,precipitation_probability',
      past_hours: '24',
      forecast_hours: '24',
      timezone: 'UTC',
      wind_speed_unit: 'kmh',
    };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const raw = await fetchJson(url, { upstream: 'open-meteo', fetchImpl: this.#options.fetchImpl });
    return parseForecastResponse(raw, sites, this.#options.now?.() ?? new Date());
  }
}

export class OpenMeteoFloodProvider implements RiverProvider {
  readonly id = 'open-meteo-flood' as const;
  readonly label = 'Open-Meteo flood (GloFAS)';
  readonly #options: OpenMeteoOptions;

  constructor(options: OpenMeteoOptions = {}) {
    this.#options = options;
  }

  async fetchRiver(sites: Site[]): Promise<RiverObservation[]> {
    if (sites.length === 0) return [];
    const url = new URL(this.#options.floodBaseUrl ?? 'https://flood-api.open-meteo.com/v1/flood');
    const params = { ...coordinateParams(sites), daily: 'river_discharge', past_days: '7', forecast_days: '7' };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const raw = await fetchJson(url, { upstream: 'open-meteo-flood', fetchImpl: this.#options.fetchImpl });
    return parseFloodResponse(raw, sites, this.#options.now?.() ?? new Date());
  }
}
