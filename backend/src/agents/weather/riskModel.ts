import {
  RISK_LEVELS,
  type AssessmentLevel,
  type HazardFeedEvent,
  type HazardType,
  type RiskFactor,
  type RiskLevel,
  type RiverObservation,
  type Site,
  type WeatherObservation,
} from '../../domain/types.ts';
import { haversineKm, round } from '../../lib/geo.ts';

/**
 * Deterministic, explainable flood/hazard risk model.
 *
 * Every factor is compared against published thresholds and yields a level.
 * The site level is the worst factor level. No LLM is involved: the same
 * inputs always produce the same assessment.
 */

export interface Thresholds {
  /** Value that maps to a score of 0 (defaults to 0). */
  floor?: number;
  watch: number;
  warning: number;
  severe: number;
}

export const THRESHOLDS = {
  /** IMD 24-hour rainfall classes: moderate ≥ 15.6, heavy ≥ 64.5, very heavy ≥ 115.6 mm. */
  rain24h: { watch: 15.6, warning: 64.5, severe: 115.6 },
  /** mm in one hour: AMS "heavy rain" 7.6; typical urban storm-drain design ≈ 20; "violent rain" 50. */
  hourly: { watch: 7.6, warning: 20, severe: 50 },
  /** Forecast river discharge ÷ this week's mean. */
  riverRatio: { floor: 1, watch: 1.5, warning: 2.5, severe: 4 },
  /** km/h: Beaufort 8 gale, 10 storm, 12 hurricane force. */
  gustKmh: { watch: 62, warning: 89, severe: 118 },
} as const satisfies Record<string, Thresholds>;

/** Rivers smaller than this are model noise at GloFAS resolution, so they are not scored. */
export const MIN_RIVER_BASELINE_M3S = 5;
/** A site this far below the regional median elevation collects runoff first. */
export const LOW_LYING_DROP_M = 10;
/** Distance within which a disaster-feed event affects a site. */
export const FEED_RADIUS_KM: Record<HazardType, number> = {
  flood: 300,
  cyclone: 300,
  earthquake: 150,
  volcano: 50,
  wildfire: 50,
  other: 50,
};
export const EARTHQUAKE_WINDOW_H = 72;

const BAND_START: Record<RiskLevel, number> = { normal: 0, watch: 25, warning: 50, severe: 75 };

export const levelRank = (level: AssessmentLevel): number => (level === 'unknown' ? -1 : RISK_LEVELS.indexOf(level));

export function maxLevel(levels: RiskLevel[]): RiskLevel {
  return levels.reduce<RiskLevel>((worst, l) => (levelRank(l) > levelRank(worst) ? l : worst), 'normal');
}

function escalate(level: RiskLevel): RiskLevel {
  return RISK_LEVELS[Math.min(RISK_LEVELS.length - 1, levelRank(level) + 1)] as RiskLevel;
}

export function classify(value: number, t: Thresholds): RiskLevel {
  if (value >= t.severe) return 'severe';
  if (value >= t.warning) return 'warning';
  if (value >= t.watch) return 'watch';
  return 'normal';
}

/** Position within the level's 25-point band, so sites of equal level can be ranked. */
export function bandScore(value: number, t: Thresholds): number {
  const level = classify(value, t);
  const [lower, upper] =
    level === 'normal'
      ? [t.floor ?? 0, t.watch]
      : level === 'watch'
        ? [t.watch, t.warning]
        : level === 'warning'
          ? [t.warning, t.severe]
          : [t.severe, t.severe * 2];
  const fraction = Math.min(1, Math.max(0, (value - lower) / (upper - lower)));
  return Math.round(BAND_START[level] + fraction * 24);
}

export function imdCategory(mm24h: number): string {
  if (mm24h <= 0) return 'no rain';
  if (mm24h < 2.5) return 'very light';
  if (mm24h < 15.6) return 'light';
  if (mm24h < 64.5) return 'moderate';
  if (mm24h < 115.6) return 'heavy';
  if (mm24h < 204.5) return 'very heavy';
  return 'extremely heavy';
}

const nextThresholdText = (value: number, t: Thresholds, unit: string) => {
  const level = classify(value, t);
  if (level === 'severe') return `severe threshold ${t.severe} ${unit} exceeded`;
  const next = level === 'normal' ? ['watch', t.watch] : level === 'watch' ? ['warning', t.warning] : ['severe', t.severe];
  return `${next[0]} at ${next[1]} ${unit}`;
};

interface ScoredFactor extends RiskFactor {
  score: number;
}

function rainFactors(obs: WeatherObservation): ScoredFactor[] {
  const factors: ScoredFactor[] = [];
  if (obs.rain_next_24h_mm !== null) {
    const v = obs.rain_next_24h_mm;
    factors.push({
      code: 'rain_forecast_24h',
      level: classify(v, THRESHOLDS.rain24h),
      score: bandScore(v, THRESHOLDS.rain24h),
      value: v,
      unit: 'mm',
      detail: `${v} mm forecast in the next 24 h (IMD: ${imdCategory(v)}); ${nextThresholdText(v, THRESHOLDS.rain24h, 'mm')}.`,
    });
  }
  if (obs.rain_past_24h_mm !== null) {
    const v = obs.rain_past_24h_mm;
    factors.push({
      code: 'rain_observed_24h',
      level: classify(v, THRESHOLDS.rain24h),
      score: bandScore(v, THRESHOLDS.rain24h),
      value: v,
      unit: 'mm',
      detail: `${v} mm fell in the past 24 h (IMD: ${imdCategory(v)}); saturated ground and waterlogging persist after rain stops.`,
    });
  }
  if (obs.max_hourly_next_6h_mm !== null) {
    const v = obs.max_hourly_next_6h_mm;
    factors.push({
      code: 'rain_intensity',
      level: classify(v, THRESHOLDS.hourly),
      score: bandScore(v, THRESHOLDS.hourly),
      value: v,
      unit: 'mm/h',
      detail: `Peak intensity ${v} mm/h in the next 6 h; ${nextThresholdText(v, THRESHOLDS.hourly, 'mm/h')}. Urban drains typically cope with about 20 mm/h.`,
    });
  }
  return factors;
}

function riverFactor(river: RiverObservation | null): ScoredFactor | null {
  if (!river || river.baseline_m3s === null || river.discharge_forecast_max_m3s === null) return null;
  if (river.baseline_m3s < MIN_RIVER_BASELINE_M3S) return null;
  const ratio = round(river.discharge_forecast_max_m3s / river.baseline_m3s, 2);
  return {
    code: 'river_rise',
    level: classify(ratio, THRESHOLDS.riverRatio),
    score: bandScore(ratio, THRESHOLDS.riverRatio),
    value: ratio,
    unit: '× weekly mean',
    detail: `Nearest modelled river peaks at ${river.discharge_forecast_max_m3s} m³/s, ${ratio}× this week's mean of ${river.baseline_m3s} m³/s; ${nextThresholdText(ratio, THRESHOLDS.riverRatio, '×')}.`,
  };
}

function windFactor(obs: WeatherObservation): ScoredFactor | null {
  if (obs.wind_gust_kmh === null) return null;
  const v = obs.wind_gust_kmh;
  return {
    code: 'wind_gust',
    level: classify(v, THRESHOLDS.gustKmh),
    score: bandScore(v, THRESHOLDS.gustKmh),
    value: v,
    unit: 'km/h',
    detail: `Gusts of ${v} km/h; ${nextThresholdText(v, THRESHOLDS.gustKmh, 'km/h')}.`,
  };
}

const FEED_LEVEL: Record<'green' | 'orange' | 'red', RiskLevel> = { green: 'watch', orange: 'warning', red: 'severe' };

function earthquakeLevel(magnitude: number | null): RiskLevel {
  if (magnitude === null) return 'normal';
  return magnitude >= 7 ? 'severe' : magnitude >= 6 ? 'warning' : magnitude >= 5 ? 'watch' : 'normal';
}

export function feedFactor(site: Site, events: HazardFeedEvent[], now: Date): ScoredFactor | null {
  let worst: { level: RiskLevel; event: HazardFeedEvent; distance: number } | null = null;
  for (const event of events) {
    const distance = haversineKm(site, event);
    if (distance > FEED_RADIUS_KM[event.type]) continue;
    let level: RiskLevel;
    if (event.type === 'earthquake') {
      const ageH = (now.getTime() - Date.parse(event.occurred_at)) / 3_600_000;
      if (ageH > EARTHQUAKE_WINDOW_H) continue;
      level = maxLevel([earthquakeLevel(event.magnitude), event.alert_level ? FEED_LEVEL[event.alert_level] : 'normal']);
    } else {
      level = event.alert_level ? FEED_LEVEL[event.alert_level] : 'watch';
    }
    if (level === 'normal') continue;
    if (!worst || levelRank(level) > levelRank(worst.level)) worst = { level, event, distance };
  }
  if (!worst) return null;
  const { level, event, distance } = worst;
  return {
    code: 'disaster_feed',
    level,
    score: BAND_START[level] + 12,
    value: round(distance, 0),
    unit: 'km away',
    detail: `${event.source.toUpperCase()} ${event.alert_level ?? ''} ${event.type}: "${event.title}" is ${round(distance, 0)} km away.`.replace(/\s+/g, ' '),
  };
}

export interface AssessmentInput {
  site: Site;
  observation: WeatherObservation | null;
  river: RiverObservation | null;
  feedEvents: HazardFeedEvent[];
  regionMedianElevation: number | null;
  now: Date;
}

export interface AssessmentOutput {
  level: AssessmentLevel;
  score: number;
  factors: RiskFactor[];
}

export function assessSite(input: AssessmentInput): AssessmentOutput {
  const { site, observation, river, feedEvents, regionMedianElevation, now } = input;
  const scored: ScoredFactor[] = [];
  if (observation) {
    scored.push(...rainFactors(observation));
    const wind = windFactor(observation);
    if (wind) scored.push(wind);
  }
  const riverF = riverFactor(river);
  if (riverF) scored.push(riverF);
  const feedF = feedFactor(site, feedEvents, now);
  if (feedF) scored.push(feedF);

  const strip = ({ score: _score, ...factor }: ScoredFactor): RiskFactor => factor;

  // Without weather we cannot call a site safe; only known bad news is reported.
  if (!observation) {
    const worst = maxLevel(scored.map((f) => f.level));
    if (worst === 'normal') return { level: 'unknown', score: 0, factors: scored.map(strip) };
  }

  let level = maxLevel(scored.map((f) => f.level));
  let score = scored.reduce((max, f) => Math.max(max, levelRank(f.level) === levelRank(level) ? f.score : 0), 0);

  const elevation = observation?.elevation_m ?? null;
  if (elevation !== null && regionMedianElevation !== null) {
    const drop = round(regionMedianElevation - elevation, 0);
    const rainDriven = scored.some((f) => f.code.startsWith('rain_') && f.level !== 'normal');
    const lowLying = drop >= LOW_LYING_DROP_M;
    const escalated = lowLying && rainDriven && level !== 'severe';
    if (escalated) {
      level = escalate(level);
      score = BAND_START[level] + 5;
    }
    scored.push({
      code: 'low_lying',
      level: escalated ? level : 'normal',
      score: 0,
      value: elevation,
      unit: 'm elevation',
      detail: lowLying
        ? `Site sits ${drop} m below the regional median elevation${escalated ? ', so rain risk is raised one level' : ''}.`
        : `Elevation ${elevation} m (${drop > 0 ? `${drop} m below` : `${Math.abs(drop)} m above`} regional median).`,
    });
  }

  return { level, score, factors: scored.map(strip) };
}
