import { z } from 'zod';

/** Treat `KEY=` (empty) in .env the same as an unset variable. */
const optionalSecret = z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? undefined : value), z.string().min(1).optional());

const booleanFlag = z
  .enum(['true', 'false'])
  .default('true')
  .transform((value) => value === 'true');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://127.0.0.1:5173'),

  OPERATOR_TOKEN: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().min(16, 'OPERATOR_TOKEN must be at least 16 characters').optional(),
  ),

  // Named operator codes: "asha:<code>,ravi:<code>" — gives every action an individual identity in the audit trail.
  OPERATOR_TOKENS: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z
      .string()
      .transform((raw, ctx) => {
        const out: Record<string, string> = {};
        for (const pair of raw
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean)) {
          const at = pair.indexOf(':');
          const name = pair.slice(0, at).trim().toLowerCase();
          const token = pair.slice(at + 1).trim();
          if (at < 1 || !/^[a-z0-9._-]{2,32}$/.test(name) || token.length < 16 || name in out) {
            ctx.addIssue({ code: 'custom', message: 'Use name:code pairs; names 2-32 chars [a-z0-9._-], unique; codes at least 16 characters' });
            return z.NEVER;
          }
          out[name] = token;
        }
        return out;
      })
      .optional(),
  ),

  DEFAULT_REGION: z.string().default('hyderabad'),
  WEATHER_MODE: z.enum(['live', 'simulation']).default('live'),
  WEATHER_PROVIDER: z.enum(['open-meteo', 'google-weather', 'openweathermap']).default('open-meteo'),
  WEATHER_POLL_INTERVAL_S: z.coerce.number().int().min(60).max(3600).default(600),
  HAZARD_FEEDS_ENABLED: booleanFlag,
  SIMULATION_SEED: z.coerce.number().int().default(42),

  GEMINI_API_KEY: optionalSecret,
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  HF_TOKEN: optionalSecret,
  HF_MODEL: z
    .string()
    .regex(/^[\w.-]+\/[\w.:-]+$/, 'HF_MODEL must look like owner/model')
    .default('openai/gpt-oss-20b'),
  GOOGLE_MAPS_SERVER_KEY: optionalSecret,
  OPENWEATHER_API_KEY: optionalSecret,

  SIM_SPEEDUP: z.coerce.number().min(1).max(600).default(30),
  AUTO_DISPATCH: booleanFlag,
  APPROVAL_RISK_THRESHOLD: z.coerce.number().min(0).max(10).default(7),
  ORTOOLS_MODE: z.enum(['auto', 'off', 'python', 'http']).default('auto'),
  ORTOOLS_PYTHON: z.string().default('python'),
  SOLVER_URL: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.url().optional()),
  SOLVER_TOKEN: optionalSecret,
  SOLVER_TIME_LIMIT_S: z.coerce.number().min(1).max(20).default(3),
});

export interface AppConfig {
  env: 'development' | 'test' | 'production';
  host: string;
  port: number;
  corsOrigins: string[];
  operatorToken: string | undefined;
  /** Named operator codes (name → code). */
  operatorTokens: Record<string, string>;
  defaultRegion: string;
  weatherMode: 'live' | 'simulation';
  weatherProvider: 'open-meteo' | 'google-weather' | 'openweathermap';
  pollIntervalMs: number;
  hazardFeedsEnabled: boolean;
  simulationSeed: number;
  gemini: { apiKey: string | undefined; model: string };
  huggingFace: { token: string | undefined; model: string };
  googleMapsServerKey: string | undefined;
  openWeatherApiKey: string | undefined;
  logistics: {
    simSpeedup: number;
    autoDispatch: boolean;
    approvalRiskThreshold: number;
  };
  solver: { mode: 'auto' | 'off' | 'python' | 'http'; python: string; url: string | undefined; token: string | undefined; timeLimitS: number };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // Hugging Face's own docs use HF_TOKEN; accept a lower-case hf_token too.
  const parsed = EnvSchema.safeParse({ ...env, HF_TOKEN: env.HF_TOKEN ?? env.hf_token });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Invalid configuration:\n  ${problems.join('\n  ')}`);
  }
  const e = parsed.data;
  return {
    env: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    corsOrigins: e.CORS_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    operatorToken: e.OPERATOR_TOKEN,
    operatorTokens: e.OPERATOR_TOKENS ?? {},
    defaultRegion: e.DEFAULT_REGION,
    weatherMode: e.WEATHER_MODE,
    weatherProvider: e.WEATHER_PROVIDER,
    pollIntervalMs: e.WEATHER_POLL_INTERVAL_S * 1000,
    hazardFeedsEnabled: e.HAZARD_FEEDS_ENABLED,
    simulationSeed: e.SIMULATION_SEED,
    gemini: { apiKey: e.GEMINI_API_KEY, model: e.GEMINI_MODEL },
    huggingFace: { token: e.HF_TOKEN, model: e.HF_MODEL },
    googleMapsServerKey: e.GOOGLE_MAPS_SERVER_KEY,
    openWeatherApiKey: e.OPENWEATHER_API_KEY,
    logistics: { simSpeedup: e.SIM_SPEEDUP, autoDispatch: e.AUTO_DISPATCH, approvalRiskThreshold: e.APPROVAL_RISK_THRESHOLD },
    solver: { mode: e.ORTOOLS_MODE, python: e.ORTOOLS_PYTHON, url: e.SOLVER_URL, token: e.SOLVER_TOKEN, timeLimitS: e.SOLVER_TIME_LIMIT_S },
  };
}
