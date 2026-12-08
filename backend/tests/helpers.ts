import type { HourlyPrecip, Region, Site, WeatherObservation } from '../src/domain/types.ts';
import type { FetchLike } from '../src/lib/http.ts';
import type { HazardFeed, RiverProvider, WeatherProvider } from '../src/providers/types.ts';

export const NOW = new Date('2026-12-08T10:00:00Z');
export const fixedClock = () => new Date(NOW);

export const SITE_A: Site = { site_id: 'TST-CMP-01', name: 'Camp A', kind: 'camp', lat: 17.4, lng: 78.45 };
export const SITE_B: Site = { site_id: 'TST-CMP-02', name: 'Camp B', kind: 'camp', lat: 17.41, lng: 78.46 };
export const SITE_FAR: Site = { site_id: 'TST-CMP-03', name: 'Camp Far', kind: 'camp', lat: 17.6, lng: 78.8 };

export const TEST_REGION: Region = {
  region_id: 'test-region',
  name: 'Test Region',
  description: 'Unit-test region',
  synthetic: true,
  georeference: 'exact',
  source: { label: 'tests' },
  center: { lat: 17.4, lng: 78.45 },
  sites: [SITE_A, SITE_B, SITE_FAR],
};

/** Builds an observation with sensible calm defaults. */
export function observation(site: Site, overrides: Partial<WeatherObservation> = {}): WeatherObservation {
  return {
    site_id: site.site_id,
    provider: 'open-meteo',
    observed_at: NOW.toISOString(),
    fetched_at: NOW.toISOString(),
    rain_last_hour_mm: 0,
    rain_past_24h_mm: 0,
    rain_next_6h_mm: 0,
    rain_next_24h_mm: 0,
    max_hourly_next_6h_mm: 0,
    precip_probability_max_24h: 0,
    wind_gust_kmh: 10,
    condition: 'Clear sky',
    elevation_m: null,
    hourly: [],
    ...overrides,
  };
}

export function hourlySeries(start: Date, values: number[]): HourlyPrecip[] {
  return values.map((precip_mm, i) => ({
    time: new Date(start.getTime() + (i + 1) * 3_600_000).toISOString(),
    precip_mm,
    probability_pct: null,
  }));
}

/** Weather provider whose next answer the test controls. */
export class ScriptedWeatherProvider implements WeatherProvider {
  readonly id = 'open-meteo' as const;
  readonly label = 'Scripted weather';
  calls = 0;
  next: (sites: Site[]) => WeatherObservation[] = (sites) => sites.map((s) => observation(s));
  fail: Error | null = null;

  async fetchObservations(sites: Site[]): Promise<WeatherObservation[]> {
    this.calls++;
    if (this.fail) throw this.fail;
    return this.next(sites);
  }
}

export const calmRiver: RiverProvider = {
  id: 'open-meteo-flood',
  label: 'Calm river',
  fetchRiver: async (sites) =>
    sites.map((s) => ({
      site_id: s.site_id,
      provider: 'open-meteo-flood' as const,
      fetched_at: NOW.toISOString(),
      discharge_today_m3s: 10,
      discharge_forecast_max_m3s: 10,
      baseline_m3s: 10,
    })),
};

export const emptyFeed: HazardFeed = { id: 'gdacs', label: 'Empty feed', fetchEvents: async () => [] };

/** fetch stub that answers by URL substring. */
export function stubFetch(routes: Record<string, unknown | ((url: string) => Response)>): FetchLike & { urls: string[] } {
  const urls: string[] = [];
  const impl = async (input: string | URL) => {
    const url = String(input);
    urls.push(url);
    for (const [fragment, answer] of Object.entries(routes)) {
      if (!url.includes(fragment)) continue;
      return typeof answer === 'function' ? (answer as (u: string) => Response)(url) : Response.json(answer);
    }
    return new Response('not found', { status: 404 });
  };
  return Object.assign(impl, { urls });
}
