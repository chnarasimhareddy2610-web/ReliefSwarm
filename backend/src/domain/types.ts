/**
 * Shared domain types for the command centre.
 * Everything here is plain data so it can be serialised to the API, the event
 * bus and (later) Firestore without transformation.
 */

export const RISK_LEVELS = ['normal', 'watch', 'warning', 'severe'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];
/** `unknown` means we have no usable observation. It is never treated as safe. */
export type AssessmentLevel = RiskLevel | 'unknown';

export type SiteKind = 'depot' | 'warehouse' | 'camp' | 'hospital' | 'shelter';

export interface Site {
  site_id: string;
  name: string;
  kind: SiteKind;
  lat: number;
  lng: number;
  /** Relief demand units from the source dataset, where available. */
  demand?: number;
  /** Human-readable locality hint. Geographic reference only. */
  area?: string;
}

export interface Region {
  region_id: string;
  name: string;
  description: string;
  /** True when sites are fictional placements rather than real facilities. */
  synthetic: boolean;
  /** How the coordinates were obtained. */
  georeference: 'exact' | 'approximate';
  source: { label: string; url?: string; license?: string };
  center: { lat: number; lng: number };
  sites: Site[];
  /** Approximate river centreline; road edges that cross it are bridges. */
  river?: { lat: number; lng: number }[];
  /** Fleet and supply defined by a benchmark dataset, when the region comes from one. */
  logistics_hint?: { vehicles: number; vehicle_capacity: number; total_supply: number; max_tour_m: number };
}

export type OperatingMode = 'live' | 'simulation';

export type WeatherProviderId = 'open-meteo' | 'google-weather' | 'openweathermap' | 'simulation';

export interface HourlyPrecip {
  /** ISO timestamp marking the end of the hour the value covers. */
  time: string;
  precip_mm: number;
  probability_pct: number | null;
}

export interface WeatherObservation {
  site_id: string;
  provider: WeatherProviderId;
  observed_at: string;
  fetched_at: string;
  rain_last_hour_mm: number | null;
  rain_past_24h_mm: number | null;
  rain_next_6h_mm: number | null;
  rain_next_24h_mm: number | null;
  max_hourly_next_6h_mm: number | null;
  precip_probability_max_24h: number | null;
  wind_gust_kmh: number | null;
  condition: string | null;
  elevation_m: number | null;
  /** Past and future hourly precipitation, oldest first. */
  hourly: HourlyPrecip[];
}

export interface RiverObservation {
  site_id: string;
  provider: 'open-meteo-flood' | 'simulation';
  fetched_at: string;
  discharge_today_m3s: number | null;
  discharge_forecast_max_m3s: number | null;
  baseline_m3s: number | null;
}

export type HazardType = 'flood' | 'cyclone' | 'earthquake' | 'volcano' | 'wildfire' | 'other';
export type FeedAlertLevel = 'green' | 'orange' | 'red';

export interface HazardFeedEvent {
  hazard_id: string;
  source: 'gdacs' | 'usgs';
  type: HazardType;
  title: string;
  alert_level: FeedAlertLevel | null;
  magnitude: number | null;
  lat: number;
  lng: number;
  occurred_at: string;
  url: string | null;
}

export type RiskFactorCode = 'rain_forecast_24h' | 'rain_observed_24h' | 'rain_intensity' | 'river_rise' | 'wind_gust' | 'disaster_feed' | 'low_lying';

export interface RiskFactor {
  code: RiskFactorCode;
  level: RiskLevel;
  value: number;
  unit: string;
  detail: string;
}

export type DataQuality = 'live' | 'fallback' | 'simulated' | 'stale' | 'unavailable';

export interface SiteAssessment {
  site_id: string;
  level: AssessmentLevel;
  /** 0–100. Bands: normal 0–24, watch 25–49, warning 50–74, severe 75–100. */
  score: number;
  factors: RiskFactor[];
  data_quality: DataQuality;
  assessed_at: string;
  previous_level: AssessmentLevel | null;
  trend: 'new' | 'rising' | 'falling' | 'steady';
  /**
   * Set when new data suggests a lower level but the downgrade is not yet
   * confirmed. Escalations apply at once; de-escalations need repeat scans.
   */
  hold: { suggested_level: AssessmentLevel; confirmations: number; required: number } | null;
}

export type AlertStatus = 'active' | 'acknowledged' | 'cleared';

export interface Alert {
  alert_id: string;
  site_id: string;
  level: RiskLevel;
  status: AlertStatus;
  message: string;
  reasons: string[];
  raised_at: string;
  updated_at: string;
  acknowledged_at: string | null;
  acknowledgement_note: string | null;
  cleared_at: string | null;
}
