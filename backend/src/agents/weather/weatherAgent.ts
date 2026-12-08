import { randomUUID } from 'node:crypto';
import type { EventBus } from '../../core/eventBus.ts';
import { createEvent, type DomainEvent } from '../../core/events.ts';
import type { Logger } from '../../core/logger.ts';
import type { SourceHealth } from '../../core/sourceHealth.ts';
import type { Alert, DataQuality, HazardFeedEvent, OperatingMode, Region, RiverObservation, SiteAssessment, WeatherObservation } from '../../domain/types.ts';
import { haversineKm, median, round } from '../../lib/geo.ts';
import type { HazardFeed, RiverProvider, WeatherProvider } from '../../providers/types.ts';
import type { Briefing, BriefingService } from './briefing.ts';
import { assessSite, FEED_RADIUS_KM } from './riskModel.ts';
import { RiskTracker, topReasons, type RawAssessment } from './riskTracker.ts';

export const WEATHER_AGENT = 'weather-hazard';

export type ScanTrigger = 'schedule' | 'manual' | 'settings' | 'simulation' | 'startup';

export interface ScanRequest {
  region: Region;
  mode: OperatingMode;
  trigger: ScanTrigger;
}

/** Typed result of one agent run (the agent contract from blueprint §4). */
export interface AgentRun {
  run_id: string;
  agent: typeof WEATHER_AGENT;
  trigger: ScanTrigger;
  region_id: string;
  mode: OperatingMode;
  status: 'ok' | 'degraded' | 'failed';
  started_at: string;
  duration_ms: number;
  weather_source: string | null;
  sites_assessed: number;
  changes: number;
  events_published: number;
  notes: string[];
}

export interface NearbyHazard extends HazardFeedEvent {
  distance_km: number;
}

export interface WeatherAgentState {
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

export interface WeatherAgentDeps {
  bus: EventBus;
  logger: Logger;
  health: SourceHealth;
  briefing: BriefingService;
  live: { weather: WeatherProvider; fallbackWeather: WeatherProvider | null; river: RiverProvider; feeds: HazardFeed[] };
  simulation: { weather: WeatherProvider; river: RiverProvider };
  now?: () => Date;
}

interface Context {
  key: string;
  regionId: string;
  mode: OperatingMode;
  tracker: RiskTracker;
  observations: Map<string, WeatherObservation>;
  river: Map<string, RiverObservation>;
  hazards: NearbyHazard[];
  seenHazardIds: Set<string>;
  briefing: Briefing | null;
  runs: AgentRun[];
}

const MAX_RUNS = 20;
const LISTING_RADIUS_KM = Math.max(...Object.values(FEED_RADIUS_KM));

/**
 * Agent 1 — Weather & Disaster Monitoring.
 *
 * Observe (weather, river, disaster feeds) → assess (deterministic risk model)
 * → detect change (tracker with hysteresis) → publish events for other agents
 * → explain (briefing). It never commits inventory or dispatch changes.
 */
export class WeatherHazardAgent {
  readonly #deps: WeatherAgentDeps;
  readonly #now: () => Date;
  #ctx: Context | null = null;
  #inFlight: { key: string; promise: Promise<AgentRun> } | null = null;
  #pendingBriefing: Promise<void> = Promise.resolve();

  constructor(deps: WeatherAgentDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? (() => new Date());
  }

  /**
   * Runs one observe-assess-publish cycle. Concurrent requests for the same
   * region and mode share one run (single-flight); different contexts queue.
   */
  scan(request: ScanRequest): Promise<AgentRun> {
    const key = `${request.region.region_id}:${request.mode}`;
    if (this.#inFlight?.key === key) return this.#inFlight.promise;
    const previous = this.#inFlight?.promise ?? Promise.resolve();
    const promise = previous.catch(() => undefined).then(() => this.#run(request, key));
    const entry = { key, promise };
    this.#inFlight = entry;
    void promise
      .finally(() => {
        if (this.#inFlight === entry) this.#inFlight = null;
      })
      .catch(() => undefined);
    return promise;
  }

  state(): WeatherAgentState | null {
    const ctx = this.#ctx;
    if (!ctx) return null;
    return {
      region_id: ctx.regionId,
      mode: ctx.mode,
      assessments: ctx.tracker.assessments(),
      observations: [...ctx.observations.values()],
      river: [...ctx.river.values()],
      nearby_hazards: ctx.hazards,
      alerts: ctx.tracker.alerts(),
      briefing: ctx.briefing,
      last_run: ctx.runs[0] ?? null,
      recent_runs: ctx.runs,
    };
  }

  acknowledgeAlert(alertId: string, note: string | null): Alert | undefined {
    const ctx = this.#ctx;
    if (!ctx) return undefined;
    const alert = ctx.tracker.acknowledge(alertId, note, this.#now());
    if (alert) {
      this.#deps.bus.publish(
        createEvent('hazard.alert_acknowledged', {
          source: WEATHER_AGENT,
          entity_id: alert.site_id,
          payload: { region_id: ctx.regionId, alert_id: alertId, note },
          now: this.#now(),
        }),
      );
    }
    return alert;
  }

  findAlert(alertId: string): Alert | undefined {
    return this.#ctx?.tracker.getAlert(alertId);
  }

  /** Resolves once any in-progress briefing has been generated (used by tests and shutdown). */
  flushBriefing(): Promise<void> {
    return this.#pendingBriefing;
  }

  #context(request: ScanRequest, key: string): Context {
    if (this.#ctx?.key !== key) {
      this.#ctx = {
        key,
        regionId: request.region.region_id,
        mode: request.mode,
        tracker: new RiskTracker(),
        observations: new Map(),
        river: new Map(),
        hazards: [],
        seenHazardIds: new Set(),
        briefing: null,
        runs: [],
      };
    }
    return this.#ctx;
  }

  async #run(request: ScanRequest, key: string): Promise<AgentRun> {
    const { region, mode, trigger } = request;
    const ctx = this.#context(request, key);
    const startedAt = this.#now();
    const started = performance.now();
    const runId = randomUUID();
    const notes: string[] = [];
    const published: DomainEvent[] = [];
    const publish = (event: DomainEvent) => {
      if (this.#deps.bus.publish(event)) published.push(event);
    };

    try {
      const [weather, river, hazards] = await Promise.all([
        this.#fetchWeather(region, mode, notes),
        this.#fetchRiver(region, mode, notes),
        this.#fetchHazards(region, mode, notes),
      ]);

      if (weather) for (const obs of weather.observations) ctx.observations.set(obs.site_id, obs);
      if (river) for (const r of river) ctx.river.set(r.site_id, r);
      if (hazards) ctx.hazards = hazards;

      const now = this.#now();
      const elevations = weather?.observations.map((o) => o.elevation_m).filter((e): e is number => e !== null) ?? [];
      const regionMedianElevation = median(elevations);
      const raw = new Map<string, RawAssessment>();
      for (const site of region.sites) {
        const observation = weather?.observations.find((o) => o.site_id === site.site_id) ?? null;
        const output = assessSite({
          site,
          observation,
          river: ctx.river.get(site.site_id) ?? null,
          feedEvents: ctx.hazards,
          regionMedianElevation,
          now,
        });
        const quality: DataQuality = observation && weather ? weather.quality : 'unavailable';
        raw.set(site.site_id, { ...output, data_quality: quality });
      }

      const outcome = ctx.tracker.update(region.sites, raw, now);
      const base = { source: WEATHER_AGENT, correlation_id: runId, now };

      for (const change of outcome.changes) {
        publish(
          createEvent('hazard.risk_changed', {
            ...base,
            entity_id: change.site.site_id,
            payload: {
              region_id: region.region_id,
              site_name: change.site.name,
              from: change.from,
              to: change.to,
              direction: change.direction,
              score: change.assessment.score,
              reasons: topReasons(change.assessment.factors),
            },
          }),
        );
      }
      for (const alert of [...outcome.raised, ...outcome.escalated]) {
        publish(
          createEvent('hazard.alert_raised', {
            ...base,
            entity_id: alert.site_id,
            payload: { region_id: region.region_id, alert_id: alert.alert_id, level: alert.level, message: alert.message },
          }),
        );
      }
      for (const alert of outcome.cleared) {
        publish(
          createEvent('hazard.alert_cleared', {
            ...base,
            entity_id: alert.site_id,
            payload: { region_id: region.region_id, alert_id: alert.alert_id, reason: 'Risk fell below warning on consecutive scans.' },
          }),
        );
      }
      for (const hazard of ctx.hazards) {
        if (ctx.seenHazardIds.has(hazard.hazard_id)) continue;
        ctx.seenHazardIds.add(hazard.hazard_id);
        publish(
          createEvent('hazard.feed_event', {
            ...base,
            entity_id: hazard.hazard_id,
            payload: { region_id: region.region_id, hazard, distance_km: hazard.distance_km },
          }),
        );
      }
      if (weather) {
        publish(
          createEvent('weather.updated', {
            ...base,
            entity_id: region.region_id,
            payload: { region_id: region.region_id, site_count: weather.observations.length, provider: weather.source, data_quality: weather.quality },
          }),
        );
      }

      const failedSources = notes.length;
      const status: AgentRun['status'] = !weather ? 'failed' : failedSources > 0 ? 'degraded' : 'ok';
      const run = this.#record(ctx, {
        run_id: runId,
        agent: WEATHER_AGENT,
        trigger,
        region_id: region.region_id,
        mode,
        status,
        started_at: startedAt.toISOString(),
        duration_ms: Math.round(performance.now() - started),
        weather_source: weather?.source ?? null,
        sites_assessed: outcome.assessments.length,
        changes: outcome.changes.length,
        events_published: published.length + 1,
        notes,
      });

      const alertsChanged = outcome.raised.length + outcome.escalated.length + outcome.cleared.length > 0;
      if (!ctx.briefing || outcome.changes.length > 0 || alertsChanged) this.#refreshBriefing(ctx, region, mode);

      publish(
        status === 'failed'
          ? createEvent('agent.run_failed', { ...base, entity_id: WEATHER_AGENT, payload: { agent: WEATHER_AGENT, run_id: runId, error: notes.join('; ') } })
          : createEvent('agent.run_completed', {
              ...base,
              entity_id: WEATHER_AGENT,
              payload: { agent: WEATHER_AGENT, run_id: runId, status, duration_ms: run.duration_ms },
            }),
      );
      return run;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#deps.logger.error('weather agent run crashed', { run_id: runId, error: message });
      const run = this.#record(ctx, {
        run_id: runId,
        agent: WEATHER_AGENT,
        trigger,
        region_id: region.region_id,
        mode,
        status: 'failed',
        started_at: startedAt.toISOString(),
        duration_ms: Math.round(performance.now() - started),
        weather_source: null,
        sites_assessed: 0,
        changes: 0,
        events_published: 1,
        notes: [...notes, message],
      });
      publish(
        createEvent('agent.run_failed', {
          source: WEATHER_AGENT,
          entity_id: WEATHER_AGENT,
          correlation_id: runId,
          payload: { agent: WEATHER_AGENT, run_id: runId, error: message },
        }),
      );
      return run;
    }
  }

  #record(ctx: Context, run: AgentRun): AgentRun {
    ctx.runs = [run, ...ctx.runs].slice(0, MAX_RUNS);
    this.#deps.logger.info('weather agent run', {
      run_id: run.run_id,
      status: run.status,
      trigger: run.trigger,
      duration_ms: run.duration_ms,
      changes: run.changes,
    });
    return run;
  }

  async #fetchWeather(
    region: Region,
    mode: OperatingMode,
    notes: string[],
  ): Promise<{ observations: WeatherObservation[]; source: string; quality: DataQuality } | null> {
    const { health } = this.#deps;
    if (mode === 'simulation') {
      const provider = this.#deps.simulation.weather;
      const observations = await health.track(provider.id, () => provider.fetchObservations(region.sites));
      return { observations, source: provider.id, quality: 'simulated' };
    }
    const { weather: primary, fallbackWeather } = this.#deps.live;
    try {
      const observations = await health.track(primary.id, () => primary.fetchObservations(region.sites));
      return { observations, source: primary.id, quality: 'live' };
    } catch (error) {
      notes.push(`${primary.label} failed: ${errorText(error)}`);
    }
    if (fallbackWeather) {
      try {
        const observations = await health.track(fallbackWeather.id, () => fallbackWeather.fetchObservations(region.sites));
        notes.push(`Used ${fallbackWeather.label} as fallback.`);
        return { observations, source: fallbackWeather.id, quality: 'fallback' };
      } catch (error) {
        notes.push(`${fallbackWeather.label} failed: ${errorText(error)}`);
      }
    }
    return null;
  }

  async #fetchRiver(region: Region, mode: OperatingMode, notes: string[]): Promise<RiverObservation[] | null> {
    const provider = mode === 'simulation' ? this.#deps.simulation.river : this.#deps.live.river;
    try {
      return await this.#deps.health.track(provider.id, () => provider.fetchRiver(region.sites));
    } catch (error) {
      notes.push(`${provider.label} failed: ${errorText(error)}`);
      return null;
    }
  }

  /** Disaster feeds are real-world data, so they are only used in live mode. */
  async #fetchHazards(region: Region, mode: OperatingMode, notes: string[]): Promise<NearbyHazard[] | null> {
    if (mode === 'simulation' || this.#deps.live.feeds.length === 0) return mode === 'simulation' ? [] : null;
    const results = await Promise.allSettled(this.#deps.live.feeds.map((feed) => this.#deps.health.track(feed.id, () => feed.fetchEvents())));
    const events: NearbyHazard[] = [];
    let anySucceeded = false;
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        notes.push(`${this.#deps.live.feeds[index]?.label ?? 'feed'} failed: ${errorText(result.reason)}`);
        return;
      }
      anySucceeded = true;
      for (const event of result.value) {
        const distance = haversineKm(region.center, event);
        if (distance <= LISTING_RADIUS_KM) events.push({ ...event, distance_km: round(distance, 0) });
      }
    });
    return anySucceeded ? events.sort((a, b) => a.distance_km - b.distance_km) : null;
  }

  #refreshBriefing(ctx: Context, region: Region, mode: OperatingMode): void {
    const context = {
      region,
      mode,
      assessments: ctx.tracker.assessments(),
      alerts: ctx.tracker.alerts(),
      nearbyHazards: ctx.hazards.map((h) => ({ title: h.title, type: h.type, distance_km: h.distance_km })),
    };
    this.#pendingBriefing = this.#pendingBriefing
      .then(() => this.#deps.briefing.generate(context))
      .then((briefing) => {
        if (this.#ctx !== ctx) return; // context switched while generating
        ctx.briefing = briefing;
        this.#deps.bus.publish(
          createEvent('hazard.briefing_updated', {
            source: WEATHER_AGENT,
            entity_id: region.region_id,
            payload: { region_id: region.region_id, generated_by: briefing.generated_by, headline: briefing.headline },
            now: this.#now(),
          }),
        );
      })
      .catch((error: unknown) => this.#deps.logger.error('briefing failed', { error: errorText(error) }));
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
