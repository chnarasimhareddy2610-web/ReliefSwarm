import type { LogisticsSnapshot } from './logistics';

/**
 * API contract: mirrors the JSON the backend serves (backend/src/domain/types.ts,
 * services/operations.ts). Kept as a separate file so the UI does not compile
 * server code.
 */

export type RiskLevel = 'normal' | 'watch' | 'warning' | 'severe';
export type AssessmentLevel = RiskLevel | 'unknown';
export type OperatingMode = 'live' | 'simulation';
export type DataQuality = 'live' | 'fallback' | 'simulated' | 'stale' | 'unavailable';

export interface Site {
  site_id: string;
  name: string;
  kind: 'depot' | 'warehouse' | 'camp' | 'hospital' | 'shelter';
  lat: number;
  lng: number;
  demand?: number;
  area?: string;
}

export interface Region {
  region_id: string;
  name: string;
  description: string;
  synthetic: boolean;
  georeference: 'exact' | 'approximate';
  source: { label: string; url?: string; license?: string };
  center: { lat: number; lng: number };
  sites: Site[];
}

export interface HourlyPrecip {
  time: string;
  precip_mm: number;
  probability_pct: number | null;
}

export interface WeatherObservation {
  site_id: string;
  provider: string;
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
  hourly: HourlyPrecip[];
}

export interface RiverObservation {
  site_id: string;
  provider: string;
  discharge_today_m3s: number | null;
  discharge_forecast_max_m3s: number | null;
  baseline_m3s: number | null;
}

export interface RiskFactor {
  code: string;
  level: RiskLevel;
  value: number;
  unit: string;
  detail: string;
}

export interface SiteAssessment {
  site_id: string;
  level: AssessmentLevel;
  score: number;
  factors: RiskFactor[];
  data_quality: DataQuality;
  assessed_at: string;
  previous_level: AssessmentLevel | null;
  trend: 'new' | 'rising' | 'falling' | 'steady';
  hold: { suggested_level: AssessmentLevel; confirmations: number; required: number } | null;
}

export interface Alert {
  alert_id: string;
  site_id: string;
  level: RiskLevel;
  status: 'active' | 'acknowledged' | 'cleared';
  message: string;
  reasons: string[];
  raised_at: string;
  updated_at: string;
  acknowledged_at: string | null;
  acknowledgement_note: string | null;
  cleared_at: string | null;
}

export interface NearbyHazard {
  hazard_id: string;
  source: 'gdacs' | 'usgs';
  type: string;
  title: string;
  alert_level: 'green' | 'orange' | 'red' | null;
  magnitude: number | null;
  occurred_at: string;
  url: string | null;
  distance_km: number;
}

export interface Briefing {
  headline: string;
  summary: string;
  actions: string[];
  generated_by: 'gemini' | 'template';
  model: string | null;
  generated_at: string;
  note: string | null;
}

export interface AgentRun {
  run_id: string;
  trigger: string;
  status: 'ok' | 'degraded' | 'failed';
  started_at: string;
  duration_ms: number;
  weather_source: string | null;
  sites_assessed: number;
  changes: number;
  events_published: number;
  notes: string[];
}

export interface WeatherState {
  region_id: string;
  mode: OperatingMode;
  assessments: SiteAssessment[];
  observations: WeatherObservation[];
  river: RiverObservation[];
  nearby_hazards: NearbyHazard[];
  alerts: Alert[];
  briefing: Briefing | null;
  last_run: AgentRun | null;
  recent_runs: AgentRun[];
}

export interface AgentRosterEntry {
  agent_id: string;
  name: string;
  step: number;
  summary: string;
  status: 'online' | 'degraded' | 'planned';
  last_run_at: string | null;
}

export interface SourceStatus {
  id: string;
  label: string;
  kind: 'weather' | 'river' | 'hazard-feed' | 'llm' | 'solver' | 'simulation';
  configured: boolean;
  note: string | null;
  state: 'idle' | 'ok' | 'error' | 'not-configured';
  calls: number;
  failures: number;
  last_success_at: string | null;
  last_error: string | null;
  last_latency_ms: number | null;
}

export interface BusEvent {
  event: {
    event_id: string;
    type: string;
    occurred_at: string;
    source: string;
    entity_id: string;
    payload: Record<string, unknown>;
    correlation_id: string | null;
  };
  delivered_to: number;
}

export type SimConditionKind = 'heavy_rain' | 'cloudburst' | 'river_surge' | 'cyclone';

export interface Snapshot {
  generated_at: string;
  settings: { region_id: string; mode: OperatingMode };
  region: Region;
  regions: { region_id: string; name: string; synthetic: boolean }[];
  weather: WeatherState | null;
  agents: AgentRosterEntry[];
  sources: SourceStatus[];
  events: BusEvent[];
  simulation: {
    seed: number;
    conditions: { condition_id: string; kind: SimConditionKind; target_site_id: string | null; created_at: string }[];
    presets: { kind: SimConditionKind; label: string; description: string }[];
  };
  schedule: { interval_s: number; next_scan_at: string | null; scanning: boolean };
  logistics: LogisticsSnapshot;
}
