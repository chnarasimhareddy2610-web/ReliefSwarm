import type { AssessmentLevel, DataQuality, SiteAssessment } from '../api/types';

/** Single source of truth for how risk levels are named, ordered and drawn. */
export const LEVEL_ORDER: AssessmentLevel[] = ['severe', 'warning', 'watch', 'normal', 'unknown'];

export const LEVEL_LABEL: Record<AssessmentLevel, string> = {
  severe: 'Severe',
  warning: 'Warning',
  watch: 'Watch',
  normal: 'Normal',
  unknown: 'No data',
};

export const LEVEL_HINT: Record<AssessmentLevel, string> = {
  severe: 'Act now: conditions threaten access or safety.',
  warning: 'Prepare: disruption likely within hours.',
  watch: 'Monitor: thresholds approaching.',
  normal: 'No threshold exceeded.',
  unknown: 'No usable data. Not assumed safe.',
};

/** Shape per level, so risk never depends on colour alone. */
export const LEVEL_SHAPE: Record<AssessmentLevel, 'octagon' | 'diamond' | 'triangle' | 'circle' | 'ring'> = {
  severe: 'octagon',
  warning: 'diamond',
  watch: 'triangle',
  normal: 'circle',
  unknown: 'ring',
};

export function levelRank(level: AssessmentLevel): number {
  return level === 'unknown' ? -1 : ['normal', 'watch', 'warning', 'severe'].indexOf(level);
}

/** Worst first; within a level, highest score first; then by name for stability. */
export function compareAssessments(a: SiteAssessment, b: SiteAssessment, nameOf: (id: string) => string): number {
  return levelRank(b.level) - levelRank(a.level) || b.score - a.score || nameOf(a.site_id).localeCompare(nameOf(b.site_id));
}

export const QUALITY_LABEL: Record<DataQuality, string> = {
  live: 'Live',
  fallback: 'Fallback source',
  simulated: 'Simulated',
  stale: 'Stale (last known)',
  unavailable: 'Unavailable',
};

export const FACTOR_LABEL: Record<string, string> = {
  rain_forecast_24h: 'Rain, next 24 h',
  rain_observed_24h: 'Rain, past 24 h',
  rain_intensity: 'Peak intensity, next 6 h',
  river_rise: 'River discharge',
  wind_gust: 'Wind gusts',
  disaster_feed: 'Disaster alert nearby',
  low_lying: 'Terrain',
};

export const TREND_LABEL: Record<SiteAssessment['trend'], string> = {
  new: 'First reading',
  rising: 'Rising',
  falling: 'Easing',
  steady: 'Steady',
};
