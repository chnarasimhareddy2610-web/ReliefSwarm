import type { WeatherHazardAgent, AgentRun, ScanTrigger, WeatherAgentState } from '../agents/weather/weatherAgent.ts';
import type { EventBus, PublishedEvent } from '../core/eventBus.ts';
import { createEvent } from '../core/events.ts';
import type { AgentId } from '../core/agentLog.ts';
import { DomainError } from '../core/errors.ts';
import type { Logger } from '../core/logger.ts';
import type { SourceHealth, SourceStatus } from '../core/sourceHealth.ts';
import { AGENT_ROSTER } from '../domain/agents.ts';
import type { OperatingMode, Region } from '../domain/types.ts';
import { SIM_PRESETS, type SimCondition, type SimConditionKind, type SimulationState } from '../providers/weather/simulation.ts';
import type { RegionRegistry } from '../regions/registry.ts';
import type { LogisticsService, LogisticsSnapshot } from './logistics.ts';

export interface OperationsSettings {
  region_id: string;
  mode: OperatingMode;
}

export class OperationsError extends DomainError {}

export interface AgentRosterEntry {
  agent_id: string;
  name: string;
  step: number;
  summary: string;
  status: 'online' | 'degraded' | 'planned';
  last_run_at: string | null;
}

export interface OperationsSnapshot {
  generated_at: string;
  settings: OperationsSettings;
  region: Region;
  regions: { region_id: string; name: string; synthetic: boolean }[];
  weather: WeatherAgentState | null;
  agents: AgentRosterEntry[];
  sources: SourceStatus[];
  events: PublishedEvent[];
  simulation: {
    seed: number;
    conditions: readonly SimCondition[];
    presets: { kind: SimConditionKind; label: string; description: string }[];
  };
  schedule: { interval_s: number; next_scan_at: string | null; scanning: boolean };
  logistics: LogisticsSnapshot;
}

/**
 * Application service for the command centre: owns the operating settings,
 * the polling schedule and simulation controls, and composes the snapshot
 * that the API and live stream serve.
 */
export class OperationsService {
  readonly #agent: WeatherHazardAgent;
  readonly #regions: RegionRegistry;
  readonly #bus: EventBus;
  readonly #health: SourceHealth;
  readonly #simulation: SimulationState;
  readonly #logger: Logger;
  #logistics: LogisticsService | null = null;
  readonly #intervalMs: number;
  readonly #now: () => Date;
  #settings: OperationsSettings;
  #timer: NodeJS.Timeout | null = null;
  #nextScanAt: Date | null = null;
  #scanning = 0;

  constructor(options: {
    agent: WeatherHazardAgent;
    regions: RegionRegistry;
    bus: EventBus;
    health: SourceHealth;
    simulation: SimulationState;
    logger: Logger;
    intervalMs: number;
    initial: OperationsSettings;
    now?: () => Date;
  }) {
    this.#agent = options.agent;
    this.#regions = options.regions;
    this.#bus = options.bus;
    this.#health = options.health;
    this.#simulation = options.simulation;
    this.#logger = options.logger;
    this.#intervalMs = options.intervalMs;
    this.#now = options.now ?? (() => new Date());
    this.#regions.require(options.initial.region_id);
    this.#settings = { ...options.initial };
  }

  /** Wired after construction because the logistics runtime reads the current region from here. */
  attachLogistics(logistics: LogisticsService): void {
    this.#logistics = logistics;
  }

  get logistics(): LogisticsService {
    if (!this.#logistics) throw new Error('Logistics runtime is not attached');
    return this.#logistics;
  }

  /** Hazard assessments for the current region and mode, or null before the first scan. */
  currentAssessments() {
    const weather = this.#agent.state();
    return weather && weather.region_id === this.#settings.region_id && weather.mode === this.#settings.mode ? weather.assessments : null;
  }

  get settings(): OperationsSettings {
    return { ...this.#settings };
  }

  get region(): Region {
    return this.#regions.require(this.#settings.region_id);
  }

  /** Runs an initial scan and then polls on a fixed interval. */
  start(): void {
    void this.scan('startup');
    this.#schedule();
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#nextScanAt = null;
  }

  async scan(trigger: ScanTrigger): Promise<AgentRun> {
    this.#scanning++;
    try {
      const region = this.region;
      const run = await this.#agent.scan({ region, mode: this.#settings.mode, trigger });
      const assessments = this.currentAssessments();
      if (assessments && region.region_id === this.#settings.region_id) this.#logistics?.onHazardScan(region, assessments);
      return run;
    } finally {
      this.#scanning--;
    }
  }

  async updateSettings(patch: Partial<OperationsSettings>): Promise<AgentRun> {
    const next = { ...this.#settings, ...patch };
    if (!this.#regions.get(next.region_id)) throw new OperationsError(404, `Unknown region "${next.region_id}"`);
    if (next.region_id !== this.#settings.region_id) this.#simulation.clear();
    this.#settings = next;
    this.#bus.publish(
      createEvent('operations.settings_changed', {
        source: 'operator',
        entity_id: next.region_id,
        payload: { region_id: next.region_id, mode: next.mode },
        now: this.#now(),
      }),
    );
    this.#logger.info('operations settings changed', { ...next });
    return this.scan('settings');
  }

  async injectCondition(kind: SimConditionKind, targetSiteId: string | null): Promise<{ condition: SimCondition; run: AgentRun }> {
    if (this.#settings.mode !== 'simulation') {
      throw new OperationsError(409, 'Conditions can only be injected in simulation mode. Switch the data source to Simulation first.');
    }
    if (targetSiteId !== null && !this.region.sites.some((s) => s.site_id === targetSiteId)) {
      throw new OperationsError(404, `Site "${targetSiteId}" is not in region ${this.region.region_id}`);
    }
    const condition = this.#simulation.add(kind, targetSiteId, this.#now());
    this.#bus.publish(
      createEvent('simulation.condition_injected', {
        source: 'operator',
        entity_id: targetSiteId ?? this.region.region_id,
        payload: { region_id: this.region.region_id, kind, target: targetSiteId ?? 'region-wide' },
        now: this.#now(),
      }),
    );
    const run = await this.scan('simulation');
    return { condition, run };
  }

  async clearConditions(): Promise<AgentRun> {
    if (this.#settings.mode !== 'simulation') throw new OperationsError(409, 'Not in simulation mode.');
    this.#simulation.clear();
    this.#bus.publish(
      createEvent('simulation.conditions_cleared', {
        source: 'operator',
        entity_id: this.region.region_id,
        payload: { region_id: this.region.region_id },
        now: this.#now(),
      }),
    );
    return this.scan('simulation');
  }

  acknowledgeAlert(alertId: string, note: string | null) {
    const existing = this.#agent.findAlert(alertId);
    if (!existing) throw new OperationsError(404, 'Alert not found.');
    const alert = this.#agent.acknowledgeAlert(alertId, note);
    if (!alert) throw new OperationsError(409, `Alert is ${existing.status}; only active alerts can be acknowledged.`);
    return alert;
  }

  snapshot(): OperationsSnapshot {
    const weather = this.#agent.state();
    const current = weather && weather.region_id === this.#settings.region_id && weather.mode === this.#settings.mode ? weather : null;
    const lastRun = current?.last_run ?? null;
    return {
      generated_at: this.#now().toISOString(),
      settings: this.settings,
      region: this.region,
      regions: this.#regions.list().map((r) => ({ region_id: r.region_id, name: r.name, synthetic: r.synthetic })),
      weather: current,
      agents: AGENT_ROSTER.map((a) => {
        if (a.agent_id === 'weather-hazard') {
          return { ...a, status: lastRun && lastRun.status !== 'ok' ? 'degraded' : 'online', last_run_at: lastRun?.started_at ?? null };
        }
        const last = this.#logistics?.log.last(a.agent_id as AgentId) ?? null;
        const live = this.#logistics?.liveAgents.has(a.agent_id as AgentId) ?? false;
        return { ...a, status: !live ? 'planned' : last?.status === 'failed' ? 'degraded' : 'online', last_run_at: last?.started_at ?? null };
      }),
      sources: this.#health.list(),
      events: this.#bus.recent(60),
      simulation: {
        seed: this.#simulation.seed,
        conditions: this.#simulation.conditions,
        presets: (Object.keys(SIM_PRESETS) as SimConditionKind[]).map((kind) => ({
          kind,
          label: SIM_PRESETS[kind].label,
          description: SIM_PRESETS[kind].description,
        })),
      },
      schedule: {
        interval_s: Math.round(this.#intervalMs / 1000),
        next_scan_at: this.#nextScanAt?.toISOString() ?? null,
        scanning: this.#scanning > 0,
      },
      logistics: this.logistics.snapshot(),
    };
  }

  #schedule(): void {
    this.#nextScanAt = new Date(this.#now().getTime() + this.#intervalMs);
    this.#timer = setTimeout(() => {
      void this.scan('schedule').finally(() => {
        if (this.#timer) this.#schedule();
      });
    }, this.#intervalMs);
    this.#timer.unref();
  }
}
