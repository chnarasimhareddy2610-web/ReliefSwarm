import type { HazardFeedEvent, RiverObservation, Site, WeatherObservation, WeatherProviderId } from '../domain/types.ts';

/** Returns one observation per site it could resolve. Throws `UpstreamError` on failure. */
export interface WeatherProvider {
  readonly id: WeatherProviderId;
  readonly label: string;
  fetchObservations(sites: Site[]): Promise<WeatherObservation[]>;
}

export interface RiverProvider {
  readonly id: 'open-meteo-flood' | 'simulation';
  readonly label: string;
  fetchRiver(sites: Site[]): Promise<RiverObservation[]>;
}

/** A global disaster feed. Results are filtered by distance in the agent. */
export interface HazardFeed {
  readonly id: 'gdacs' | 'usgs';
  readonly label: string;
  fetchEvents(): Promise<HazardFeedEvent[]>;
}
