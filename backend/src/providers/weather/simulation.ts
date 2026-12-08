import { randomUUID } from 'node:crypto';
import type { HourlyPrecip, RiverObservation, Site, WeatherObservation } from '../../domain/types.ts';
import { haversineKm, round } from '../../lib/geo.ts';
import { createRandom, hashString } from '../../lib/random.ts';
import type { RiverProvider, WeatherProvider } from '../types.ts';
import { summariseHourly } from './hourly.ts';

export const SIM_CONDITION_KINDS = ['heavy_rain', 'cloudburst', 'river_surge', 'cyclone'] as const;
export type SimConditionKind = (typeof SIM_CONDITION_KINDS)[number];

export interface SimCondition {
  condition_id: string;
  kind: SimConditionKind;
  /** Centre of the condition. `null` applies it evenly to every site in the region. */
  target_site_id: string | null;
  created_at: string;
}

interface Preset {
  label: string;
  description: string;
  /** e-folding distance in km for the effect around the target site. */
  radius_km: number;
  past_mm_per_hour: number;
  /** Extra rain in hour h (1 = next hour) of the forecast. */
  future_mm: (h: number) => number;
  gust_kmh: number;
  river_ratio: number;
}

const bell = (peak: number, centre: number, width: number) => (h: number) => peak * Math.exp(-((h - centre) ** 2) / width);

export const SIM_PRESETS: Record<SimConditionKind, Preset> = {
  heavy_rain: {
    label: 'Heavy rain band',
    description: 'Steady heavy rain: about 40 mm already fallen and about 80 mm more forecast over 24 h.',
    radius_km: 8,
    past_mm_per_hour: 2,
    future_mm: (h) => 2 + bell(6, 4, 8)(h),
    gust_kmh: 35,
    river_ratio: 1.3,
  },
  cloudburst: {
    label: 'Cloudburst',
    description: 'Short, violent rain cell: up to about 75 mm in one hour, very localised.',
    radius_km: 2.5,
    past_mm_per_hour: 0,
    future_mm: bell(75, 2, 1.5),
    gust_kmh: 55,
    river_ratio: 1,
  },
  river_surge: {
    label: 'River surge',
    description: 'Upstream release or catchment runoff: river discharge rises to about 3.5× this week’s mean.',
    radius_km: 6,
    past_mm_per_hour: 0,
    future_mm: () => 0,
    gust_kmh: 0,
    river_ratio: 3.5,
  },
  cyclone: {
    label: 'Cyclonic storm',
    description: 'Region-wide storm-force gusts with very heavy rain.',
    radius_km: 40,
    past_mm_per_hour: 1,
    future_mm: (h) => 4 + bell(12, 6, 10)(h),
    gust_kmh: 125,
    river_ratio: 2,
  },
};

const BASE_RIVER_M3S = 40;
const HOUR_MS = 3_600_000;

/** Holds the operator-injected conditions for the active simulation. */
export class SimulationState {
  #conditions: SimCondition[] = [];
  readonly seed: number;

  constructor(seed: number) {
    this.seed = seed;
  }

  get conditions(): readonly SimCondition[] {
    return this.#conditions;
  }

  add(kind: SimConditionKind, targetSiteId: string | null, now = new Date()): SimCondition {
    const condition: SimCondition = { condition_id: randomUUID(), kind, target_site_id: targetSiteId, created_at: now.toISOString() };
    this.#conditions = [...this.#conditions, condition].slice(-10);
    return condition;
  }

  clear(): void {
    this.#conditions = [];
  }

  /** Strength (0–1) of each active condition at a given site. */
  weightsFor(site: Site, sites: Site[]): { preset: Preset; weight: number }[] {
    return this.#conditions.map((condition) => {
      const preset = SIM_PRESETS[condition.kind];
      if (condition.target_site_id === null) return { preset, weight: 1 };
      const target = sites.find((s) => s.site_id === condition.target_site_id);
      if (!target) return { preset, weight: 0 };
      return { preset, weight: Math.exp(-haversineKm(site, target) / preset.radius_km) };
    });
  }
}

const floorToHour = (date: Date) => new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS);

/**
 * Deterministic weather: the same seed, sites and conditions always give the
 * same observations. Baseline weather is calm, with light random showers.
 */
export class SimulatedWeatherProvider implements WeatherProvider {
  readonly id = 'simulation' as const;
  readonly label = 'Simulation (seeded)';
  readonly #state: SimulationState;
  readonly #now: () => Date;

  constructor(state: SimulationState, now: () => Date = () => new Date()) {
    this.#state = state;
    this.#now = now;
  }

  async fetchObservations(sites: Site[]): Promise<WeatherObservation[]> {
    const fetchedAt = this.#now();
    const hourStart = floorToHour(fetchedAt);
    return sites.map((site) => {
      const random = createRandom(this.#state.seed ^ hashString(site.site_id));
      const effects = this.#state.weightsFor(site, sites);
      const hourly: HourlyPrecip[] = [];
      for (let h = -23; h <= 24; h++) {
        const baseline = random() < 0.12 ? random() * 0.8 : 0;
        let extra = 0;
        for (const { preset, weight } of effects) {
          extra += weight * (h <= 0 ? preset.past_mm_per_hour : preset.future_mm(h));
        }
        const probability = Math.min(100, Math.round(random() * 20 + Math.min(80, extra * 12)));
        hourly.push({
          time: new Date(hourStart.getTime() + h * HOUR_MS).toISOString(),
          precip_mm: round(baseline + extra, 1),
          probability_pct: probability,
        });
      }
      const baseGust = 12 + random() * 18;
      const gust = Math.max(baseGust, ...effects.map(({ preset, weight }) => preset.gust_kmh * weight));
      const summary = summariseHourly(hourly, hourStart);
      return {
        site_id: site.site_id,
        provider: 'simulation',
        observed_at: hourStart.toISOString(),
        fetched_at: fetchedAt.toISOString(),
        ...summary,
        wind_gust_kmh: round(gust, 1),
        condition: describeSimulated(summary.max_hourly_next_6h_mm ?? 0, gust),
        elevation_m: null,
        hourly,
      };
    });
  }
}

function describeSimulated(maxHourly: number, gust: number): string {
  if (gust >= 89) return 'Storm-force winds and rain';
  if (maxHourly >= 50) return 'Violent rain';
  if (maxHourly >= 7.6) return 'Heavy rain';
  if (maxHourly >= 2.5) return 'Moderate rain';
  if (maxHourly > 0) return 'Light rain';
  return 'Dry';
}

export class SimulatedRiverProvider implements RiverProvider {
  readonly id = 'simulation' as const;
  readonly label = 'Simulation (seeded)';
  readonly #state: SimulationState;
  readonly #now: () => Date;

  constructor(state: SimulationState, now: () => Date = () => new Date()) {
    this.#state = state;
    this.#now = now;
  }

  async fetchRiver(sites: Site[]): Promise<RiverObservation[]> {
    return sites.map((site) => {
      const ratio = this.#state.weightsFor(site, sites).reduce((max, { preset, weight }) => Math.max(max, 1 + (preset.river_ratio - 1) * weight), 1);
      return {
        site_id: site.site_id,
        provider: 'simulation',
        fetched_at: this.#now().toISOString(),
        discharge_today_m3s: BASE_RIVER_M3S,
        discharge_forecast_max_m3s: round(BASE_RIVER_M3S * ratio, 1),
        baseline_m3s: BASE_RIVER_M3S,
      };
    });
  }
}
