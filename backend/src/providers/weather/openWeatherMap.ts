import { z } from 'zod';
import type { HourlyPrecip, Site, WeatherObservation } from '../../domain/types.ts';
import { fetchJson, mapWithConcurrency, type FetchLike } from '../../lib/http.ts';
import { round } from '../../lib/geo.ts';
import type { WeatherProvider } from '../types.ts';
import { summariseHourly } from './hourly.ts';

/**
 * OpenWeatherMap free tier ("Current weather" + "5 day / 3 hour forecast").
 * The forecast is in 3-hour blocks; each block is split evenly into three
 * hourly values, so hourly intensity from this provider is an approximation.
 * The free tier has no 24-hour rainfall history, so that figure is null.
 */
const CurrentSchema = z.object({
  dt: z.number(),
  rain: z.object({ '1h': z.number().optional() }).optional(),
  wind: z.object({ gust: z.number().optional(), speed: z.number().optional() }).optional(),
  weather: z.array(z.object({ description: z.string() })).optional(),
});

const ForecastSchema = z.object({
  list: z.array(
    z.object({
      dt: z.number(),
      pop: z.number().optional(),
      rain: z.object({ '3h': z.number().optional() }).optional(),
    }),
  ),
});

const MS_PER_S_TO_KMH = 3.6;

export function parseOpenWeatherMap(site: Site, currentRaw: unknown, forecastRaw: unknown, fetchedAt: Date): WeatherObservation {
  const current = CurrentSchema.parse(currentRaw);
  const forecast = ForecastSchema.parse(forecastRaw);
  const observedAt = new Date(current.dt * 1000);

  const lastHour: HourlyPrecip = { time: observedAt.toISOString(), precip_mm: current.rain?.['1h'] ?? 0, probability_pct: null };
  const future: HourlyPrecip[] = forecast.list.flatMap((block) => {
    const perHour = (block.rain?.['3h'] ?? 0) / 3;
    const blockEnd = block.dt * 1000; // `rain.3h` is the volume for the 3 hours ending at `dt`
    return [2, 1, 0].map((hoursBeforeEnd) => ({
      time: new Date(blockEnd - hoursBeforeEnd * 3_600_000).toISOString(),
      precip_mm: round(perHour, 2),
      probability_pct: block.pop === undefined ? null : Math.round(block.pop * 100),
    }));
  });
  const hourly = [lastHour, ...future];
  const gust = current.wind?.gust ?? current.wind?.speed;

  return {
    site_id: site.site_id,
    provider: 'openweathermap',
    observed_at: observedAt.toISOString(),
    fetched_at: fetchedAt.toISOString(),
    ...summariseHourly(hourly, observedAt),
    rain_past_24h_mm: null,
    wind_gust_kmh: gust === undefined ? null : round(gust * MS_PER_S_TO_KMH, 1),
    condition: current.weather?.[0]?.description ?? null,
    elevation_m: null,
    hourly,
  };
}

export class OpenWeatherMapProvider implements WeatherProvider {
  readonly id = 'openweathermap' as const;
  readonly label = 'OpenWeatherMap';
  readonly #apiKey: string;
  readonly #fetchImpl: FetchLike | undefined;
  readonly #now: () => Date;

  constructor(options: { apiKey: string; fetchImpl?: FetchLike; now?: () => Date }) {
    this.#apiKey = options.apiKey;
    this.#fetchImpl = options.fetchImpl;
    this.#now = options.now ?? (() => new Date());
  }

  async fetchObservations(sites: Site[]): Promise<WeatherObservation[]> {
    const call = (path: string, site: Site, extra: Record<string, string> = {}) => {
      const url = new URL(`https://api.openweathermap.org/data/2.5/${path}`);
      const params = { lat: String(site.lat), lon: String(site.lng), units: 'metric', appid: this.#apiKey, ...extra };
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      return fetchJson(url, { upstream: 'openweathermap', fetchImpl: this.#fetchImpl });
    };
    return mapWithConcurrency(sites, 4, async (site) => {
      const [current, forecast] = await Promise.all([call('weather', site), call('forecast', site, { cnt: '8' })]);
      return parseOpenWeatherMap(site, current, forecast, this.#now());
    });
  }
}
