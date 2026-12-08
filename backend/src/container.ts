import { existsSync } from 'node:fs';
import path from 'node:path';
import { BestOfSolver, HttpOrToolsSolver, PythonOrToolsSolver, type CvrpSolver } from './agents/fleet/solvers.ts';
import { BriefingService } from './agents/weather/briefing.ts';
import { WeatherHazardAgent } from './agents/weather/weatherAgent.ts';
import type { AppConfig } from './config.ts';
import { EventBus } from './core/eventBus.ts';
import type { Logger } from './core/logger.ts';
import { SourceHealth } from './core/sourceHealth.ts';
import { createSnapshotStream, type SnapshotStream } from './http/stream.ts';
import type { FetchLike } from './lib/http.ts';
import { GeminiClient } from './providers/gemini.ts';
import { HuggingFaceClient, LlmRouter, type LlmProvider } from './providers/llm.ts';
import { GdacsFeed } from './providers/hazards/gdacs.ts';
import { UsgsEarthquakeFeed } from './providers/hazards/usgs.ts';
import type { HazardFeed, WeatherProvider } from './providers/types.ts';
import { GoogleWeatherProvider } from './providers/weather/googleWeather.ts';
import { OpenMeteoFloodProvider, OpenMeteoWeatherProvider } from './providers/weather/openMeteo.ts';
import { OpenWeatherMapProvider } from './providers/weather/openWeatherMap.ts';
import { SimulatedRiverProvider, SimulatedWeatherProvider, SimulationState } from './providers/weather/simulation.ts';
import { createDefaultRegistry, type RegionRegistry } from './regions/registry.ts';
import { LogisticsService } from './services/logistics.ts';
import { OperationsService } from './services/operations.ts';

export interface Container {
  bus: EventBus;
  health: SourceHealth;
  agent: WeatherHazardAgent;
  operations: OperationsService;
  logistics: LogisticsService;
  stream: SnapshotStream;
  briefing: BriefingService;
}

export interface ContainerOverrides {
  fetchImpl?: FetchLike;
  regions?: RegionRegistry;
  now?: () => Date;
  liveWeather?: WeatherProvider;
  feeds?: HazardFeed[];
  solver?: CvrpSolver;
  autoPlan?: boolean;
}

/** Composition root: the only place that knows which concrete providers are in use. */
export function buildContainer(config: AppConfig, logger: Logger, overrides: ContainerOverrides = {}): Container {
  const { fetchImpl, now } = overrides;
  const bus = new EventBus({ logger });
  const health = new SourceHealth(now);
  const regions = overrides.regions ?? createDefaultRegistry();
  const simulation = new SimulationState(config.simulationSeed);

  // Weather providers: Open-Meteo is keyless and always available as a fallback.
  const openMeteo = new OpenMeteoWeatherProvider({ fetchImpl, now });
  const google = config.googleMapsServerKey ? new GoogleWeatherProvider({ apiKey: config.googleMapsServerKey, fetchImpl, now }) : null;
  const owm = config.openWeatherApiKey ? new OpenWeatherMapProvider({ apiKey: config.openWeatherApiKey, fetchImpl, now }) : null;

  let primary: WeatherProvider = openMeteo;
  if (config.weatherProvider === 'google-weather' && google) primary = google;
  else if (config.weatherProvider === 'openweathermap' && owm) primary = owm;
  else if (config.weatherProvider !== 'open-meteo') {
    logger.warn('selected weather provider has no API key; using Open-Meteo', { provider: config.weatherProvider });
  }
  if (overrides.liveWeather) primary = overrides.liveWeather;
  const fallback = primary.id === 'open-meteo' ? null : openMeteo;

  const selectedNote = (id: string) => (primary.id === id ? 'Primary weather source' : fallback?.id === id ? 'Fallback if primary fails' : null);
  health.register('open-meteo', openMeteo.label, 'weather', true, selectedNote('open-meteo') ?? 'Available, not selected');
  health.register(
    'google-weather',
    'Google Weather API',
    'weather',
    google !== null,
    google ? (selectedNote('google-weather') ?? 'Key present; set WEATHER_PROVIDER=google-weather to use') : 'Add GOOGLE_MAPS_SERVER_KEY to enable',
  );
  health.register(
    'openweathermap',
    'OpenWeatherMap',
    'weather',
    owm !== null,
    owm ? (selectedNote('openweathermap') ?? 'Key present; set WEATHER_PROVIDER=openweathermap to use') : 'Add OPENWEATHER_API_KEY to enable',
  );
  if (overrides.liveWeather) health.register(primary.id, primary.label, 'weather', true, 'Primary weather source');

  const river = new OpenMeteoFloodProvider({ fetchImpl, now });
  health.register(river.id, river.label, 'river', true, 'River discharge forecast, keyless');

  const feeds: HazardFeed[] = overrides.feeds ?? (config.hazardFeedsEnabled ? [new GdacsFeed({ fetchImpl, now }), new UsgsEarthquakeFeed({ fetchImpl })] : []);
  for (const feed of feeds) health.register(feed.id, feed.label, 'hazard-feed', true, 'Public disaster feed, keyless');

  health.register('simulation', 'Seeded simulation', 'simulation', true, `Seed ${config.simulationSeed}; used only in Simulation mode`);

  // Language models: Gemini first (Google), Hugging Face as fallback, deterministic templates last.
  const llmProviders: LlmProvider[] = [];
  if (config.gemini.apiKey) llmProviders.push(new GeminiClient({ apiKey: config.gemini.apiKey, model: config.gemini.model, fetchImpl }));
  if (config.huggingFace.token) llmProviders.push(new HuggingFaceClient({ token: config.huggingFace.token, model: config.huggingFace.model, fetchImpl }));
  health.register(
    'gemini',
    `Gemini (${config.gemini.model})`,
    'llm',
    Boolean(config.gemini.apiKey),
    config.gemini.apiKey ? 'Primary language model' : 'Add GEMINI_API_KEY to enable',
  );
  health.register(
    'huggingface',
    `Hugging Face (${config.huggingFace.model})`,
    'llm',
    Boolean(config.huggingFace.token),
    config.huggingFace.token ? (config.gemini.apiKey ? 'Fallback if Gemini fails' : 'Language model in use') : 'Add HF_TOKEN to enable',
  );
  const llm = new LlmRouter(llmProviders, { health, logger });
  const briefing = new BriefingService({ llm, logger, now, health });

  const agent = new WeatherHazardAgent({
    bus,
    logger,
    health,
    briefing,
    now,
    live: { weather: primary, fallbackWeather: fallback, river, feeds },
    simulation: { weather: new SimulatedWeatherProvider(simulation, now), river: new SimulatedRiverProvider(simulation, now) },
  });

  const operations = new OperationsService({
    agent,
    regions,
    bus,
    health,
    simulation,
    logger,
    now,
    intervalMs: config.pollIntervalMs,
    initial: { region_id: regions.get(config.defaultRegion) ? config.defaultRegion : 'hyderabad', mode: config.weatherMode },
  });

  const solver = overrides.solver ?? buildSolver(config, logger, fetchImpl);
  health.register('or-tools', 'Google OR-Tools (CVRP)', 'solver', config.solver.mode !== 'off', solverNote(config));
  const logistics = new LogisticsService({
    bus,
    llm: llm.available ? llm : null,
    solver,
    logger,
    autoPlan: overrides.autoPlan,
    now,
    settings: { seed: config.simulationSeed, ...config.logistics },
    region: () => operations.region,
    assessments: () => operations.currentAssessments(),
  });
  operations.attachLogistics(logistics);

  const stream = createSnapshotStream({ bus, operations });
  logistics.onChange(() => stream.notify());
  return { bus, health, agent, operations, logistics, stream, briefing };
}

/** Repo-local virtualenv created by `npm run solver:install` at the repository root. */
const LOCAL_VENV_PYTHON = path.resolve(import.meta.dirname, '../../solver/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const SOLVER_SCRIPT = path.resolve(import.meta.dirname, '../../solver/cvrp_solver.py');

/**
 * Fleet optimiser: Google OR-Tools when reachable (local Python or an HTTP
 * service), always backed by the built-in savings + 2-opt heuristic.
 */
function buildSolver(config: AppConfig, logger: Logger, fetchImpl?: FetchLike): CvrpSolver {
  const { mode, url, token, timeLimitS } = config.solver;
  if (mode === 'off') return new BestOfSolver({ primary: null, logger });
  if ((mode === 'http' || mode === 'auto') && url) return new BestOfSolver({ primary: new HttpOrToolsSolver({ url, token, timeLimitS, fetchImpl }), logger });
  const python = config.solver.python === 'python' && existsSync(LOCAL_VENV_PYTHON) ? LOCAL_VENV_PYTHON : config.solver.python;
  const local = new PythonOrToolsSolver({ python, script: SOLVER_SCRIPT, timeLimitS });
  return new BestOfSolver({ primary: local, ready: () => local.available(), logger });
}

function solverNote(config: AppConfig): string {
  if (config.solver.mode === 'off') return 'Disabled (ORTOOLS_MODE=off); using savings + 2-opt';
  if (config.solver.url) return `HTTP solver at ${new URL(config.solver.url).host}; falls back to savings + 2-opt`;
  return existsSync(LOCAL_VENV_PYTHON) ? 'Local Python (solver/.venv); keyless' : 'Run npm run solver:install to enable; savings + 2-opt meanwhile';
}
