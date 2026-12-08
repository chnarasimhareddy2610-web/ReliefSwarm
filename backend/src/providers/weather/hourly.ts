import type { HourlyPrecip, WeatherObservation } from '../../domain/types.ts';
import { round } from '../../lib/geo.ts';

type HourlySummary = Pick<
  WeatherObservation,
  'rain_last_hour_mm' | 'rain_past_24h_mm' | 'rain_next_6h_mm' | 'rain_next_24h_mm' | 'max_hourly_next_6h_mm' | 'precip_probability_max_24h'
>;

const HOUR_MS = 3_600_000;

/**
 * Derives the rainfall figures the risk model needs from an hourly series.
 * Each entry's `time` marks the END of the hour it covers, so an entry with
 * time ≤ now is already observed and one with time > now is a forecast.
 */
export function summariseHourly(hourly: HourlyPrecip[], now: Date): HourlySummary {
  const nowMs = now.getTime();
  const past = hourly.filter((h) => {
    const t = Date.parse(h.time);
    return t <= nowMs && t > nowMs - 24 * HOUR_MS;
  });
  const future = hourly.filter((h) => Date.parse(h.time) > nowMs);
  const next6 = future.slice(0, 6);
  const next24 = future.slice(0, 24);
  const sum = (list: HourlyPrecip[]) =>
    round(
      list.reduce((acc, h) => acc + h.precip_mm, 0),
      1,
    );
  const probabilities = next24.map((h) => h.probability_pct).filter((p): p is number => p !== null);

  return {
    rain_last_hour_mm: past.length > 0 ? round((past[past.length - 1] as HourlyPrecip).precip_mm, 1) : null,
    rain_past_24h_mm: past.length > 0 ? sum(past) : null,
    rain_next_6h_mm: next6.length > 0 ? sum(next6) : null,
    rain_next_24h_mm: next24.length > 0 ? sum(next24) : null,
    max_hourly_next_6h_mm: next6.length > 0 ? round(Math.max(...next6.map((h) => h.precip_mm)), 1) : null,
    precip_probability_max_24h: probabilities.length > 0 ? Math.max(...probabilities) : null,
  };
}

/** WMO weather interpretation codes used by Open-Meteo. */
export function describeWmoCode(code: number | null | undefined): string | null {
  if (code === null || code === undefined) return null;
  if (code === 0) return 'Clear sky';
  if (code <= 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code === 61) return 'Slight rain';
  if (code === 63) return 'Moderate rain';
  if (code === 65) return 'Heavy rain';
  if (code === 66 || code === 67) return 'Freezing rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code === 80) return 'Rain showers';
  if (code === 81) return 'Heavy rain showers';
  if (code === 82) return 'Violent rain showers';
  if (code === 85 || code === 86) return 'Snow showers';
  if (code === 95) return 'Thunderstorm';
  if (code === 96 || code === 99) return 'Thunderstorm with hail';
  return 'Unclassified';
}
