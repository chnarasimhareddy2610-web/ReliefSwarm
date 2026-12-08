import { z } from 'zod';
import type { HourlyPrecip, Site, WeatherObservation } from '../../domain/types.ts';
import { fetchJson, mapWithConcurrency, type FetchLike } from '../../lib/http.ts';
import type { WeatherProvider } from '../types.ts';
import { summariseHourly } from './hourly.ts';

/**
 * Google Maps Platform Weather API (https://developers.google.com/maps/documentation/weather).
 * Needs a server-side Maps Platform key with the Weather API enabled.
 * The key is sent in the `X-Goog-Api-Key` header, never in the URL.
 */
const Quantity = z.object({ quantity: z.number().optional() }).optional();
const Percent = z.object({ percent: z.number().optional() }).optional();

const CurrentSchema = z.object({
  currentTime: z.string(),
  weatherCondition: z.object({ description: z.object({ text: z.string() }).optional() }).optional(),
  precipitation: z.object({ qpf: Quantity, probability: Percent }).optional(),
  wind: z.object({ gust: z.object({ value: z.number().optional() }).optional() }).optional(),
  currentConditionsHistory: z.object({ qpf: Quantity }).optional(),
});

const ForecastSchema = z.object({
  forecastHours: z
    .array(
      z.object({
        interval: z.object({ endTime: z.string() }),
        precipitation: z.object({ qpf: Quantity, probability: Percent }).optional(),
      }),
    )
    .default([]),
});

export function parseGoogleWeather(site: Site, currentRaw: unknown, forecastRaw: unknown, fetchedAt: Date): WeatherObservation {
  const current = CurrentSchema.parse(currentRaw);
  const forecast = ForecastSchema.parse(forecastRaw);
  const observedAt = new Date(current.currentTime);

  const future: HourlyPrecip[] = forecast.forecastHours.map((h) => ({
    time: new Date(h.interval.endTime).toISOString(),
    precip_mm: h.precipitation?.qpf?.quantity ?? 0,
    probability_pct: h.precipitation?.probability?.percent ?? null,
  }));
  const lastHour: HourlyPrecip = {
    time: observedAt.toISOString(),
    precip_mm: current.precipitation?.qpf?.quantity ?? 0,
    probability_pct: null,
  };
  const summary = summariseHourly([lastHour, ...future], observedAt);

  return {
    site_id: site.site_id,
    provider: 'google-weather',
    observed_at: observedAt.toISOString(),
    fetched_at: fetchedAt.toISOString(),
    ...summary,
    // The API reports the 24 h history total directly; the hourly series only has the last hour.
    rain_past_24h_mm: current.currentConditionsHistory?.qpf?.quantity ?? summary.rain_past_24h_mm,
    wind_gust_kmh: current.wind?.gust?.value ?? null,
    condition: current.weatherCondition?.description?.text ?? null,
    elevation_m: null,
    hourly: [lastHour, ...future],
  };
}

export class GoogleWeatherProvider implements WeatherProvider {
  readonly id = 'google-weather' as const;
  readonly label = 'Google Weather API';
  readonly #apiKey: string;
  readonly #fetchImpl: FetchLike | undefined;
  readonly #now: () => Date;

  constructor(options: { apiKey: string; fetchImpl?: FetchLike; now?: () => Date }) {
    this.#apiKey = options.apiKey;
    this.#fetchImpl = options.fetchImpl;
    this.#now = options.now ?? (() => new Date());
  }

  async fetchObservations(sites: Site[]): Promise<WeatherObservation[]> {
    const headers = { 'X-Goog-Api-Key': this.#apiKey };
    const call = (path: string, site: Site, extra: Record<string, string> = {}) => {
      const url = new URL(`https://weather.googleapis.com/v1/${path}`);
      url.searchParams.set('location.latitude', String(site.lat));
      url.searchParams.set('location.longitude', String(site.lng));
      for (const [key, value] of Object.entries(extra)) url.searchParams.set(key, value);
      return fetchJson(url, { upstream: 'google-weather', fetchImpl: this.#fetchImpl, headers });
    };
    // The API is per-location; keep concurrency low to respect quota.
    return mapWithConcurrency(sites, 4, async (site) => {
      const [current, forecast] = await Promise.all([
        call('currentConditions:lookup', site),
        call('forecast/hours:lookup', site, { hours: '24', pageSize: '24' }),
      ]);
      return parseGoogleWeather(site, current, forecast, this.#now());
    });
  }
}
