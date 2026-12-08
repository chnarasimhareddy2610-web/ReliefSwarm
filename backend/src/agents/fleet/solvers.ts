import { spawn } from 'node:child_process';
import type { Logger } from '../../core/logger.ts';
import type { FetchLike } from '../../lib/http.ts';
import { savings2opt, totalCost, type CvrpProblem, type CvrpSolution } from './cvrp.ts';

export interface CvrpSolver {
  readonly name: string;
  solve(problem: CvrpProblem): Promise<CvrpSolution>;
}

/** Pure TypeScript heuristic: always available, sub-millisecond for relief-sized problems. */
export class SavingsSolver implements CvrpSolver {
  readonly name = 'savings-2opt';
  async solve(problem: CvrpProblem): Promise<CvrpSolution> {
    return savings2opt(problem);
  }
}

/** Integer scaling for OR-Tools (it works on integers): 0.1 kg and 0.1 L resolution. */
const SCALE = 10;
/** Stand-in for "unlimited" capacity in the integer wire format. */
const MAX_INT = 1e12;

interface WireResult {
  status: 'feasible' | 'infeasible' | 'error';
  routes: number[][];
  objective: number | null;
  error?: string;
}

export function toWire(problem: CvrpProblem, timeLimitS: number) {
  return {
    matrix: problem.matrix.map((row) => row.map((v) => (Number.isFinite(v) ? Math.round(v) : 10_000_000))),
    demand_kg: problem.demands.map((d, i) => (i === 0 ? 0 : Math.ceil(d.kg * SCALE))),
    demand_l: problem.demands.map((d, i) => (i === 0 ? 0 : Math.ceil(d.l * SCALE))),
    capacity_kg: Math.floor(Math.min(problem.capacity.kg * SCALE, MAX_INT)),
    capacity_l: Math.floor(Math.min(problem.capacity.l * SCALE, MAX_INT)),
    max_route_cost: problem.maxRouteCost === undefined || !Number.isFinite(problem.maxRouteCost) ? null : Math.floor(problem.maxRouteCost),
    time_limit_s: timeLimitS,
  };
}

function fromWire(problem: CvrpProblem, wire: WireResult, runtimeMs: number): CvrpSolution {
  if (wire.status !== 'feasible') throw new Error(wire.error ?? `OR-Tools returned ${wire.status}`);
  const n = problem.matrix.length - 1;
  const seen = new Set(wire.routes.flat());
  if (seen.size !== n || wire.routes.flat().length !== n || [...seen].some((i) => !Number.isInteger(i) || i < 1 || i > n)) {
    throw new Error('OR-Tools solution does not visit every stop exactly once');
  }
  return { routes: wire.routes, cost: totalCost(problem.matrix, wire.routes), solver: 'or-tools', status: 'feasible', runtime_ms: runtimeMs, note: null };
}

/**
 * Google OR-Tools via a local Python process (solver/cvrp_solver.py). No API
 * key; needs `pip install ortools`. Availability is probed once.
 */
export class PythonOrToolsSolver implements CvrpSolver {
  readonly name = 'or-tools';
  readonly #python: string;
  readonly #script: string;
  readonly #timeLimitS: number;
  #available: Promise<boolean> | null = null;

  constructor(options: { python: string; script: string; timeLimitS: number }) {
    this.#python = options.python;
    this.#script = options.script;
    this.#timeLimitS = options.timeLimitS;
  }

  available(): Promise<boolean> {
    this.#available ??= this.#run(['-c', 'import ortools'], '', 15_000).then(
      () => true,
      () => false,
    );
    return this.#available;
  }

  async solve(problem: CvrpProblem): Promise<CvrpSolution> {
    const started = performance.now();
    const out = await this.#run([this.#script], JSON.stringify(toWire(problem, this.#timeLimitS)), (this.#timeLimitS + 10) * 1000);
    return fromWire(problem, JSON.parse(out) as WireResult, Math.round(performance.now() - started));
  }

  #run(args: string[], input: string, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.#python, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, timeout: timeoutMs });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve(stdout) : reject(new Error(stderr.trim().split('\n').at(-1) || stdout || `exit ${code}`))));
      child.stdin.end(input);
    });
  }
}

/** OR-Tools behind HTTP (the Vercel Python service in /solver/api). */
export class HttpOrToolsSolver implements CvrpSolver {
  readonly name = 'or-tools';
  readonly #url: string;
  readonly #timeLimitS: number;
  readonly #fetch: FetchLike;
  readonly #token: string | undefined;

  constructor(options: { url: string; timeLimitS: number; token?: string; fetchImpl?: FetchLike }) {
    this.#url = options.url;
    this.#token = options.token;
    this.#timeLimitS = options.timeLimitS;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async solve(problem: CvrpProblem): Promise<CvrpSolution> {
    const started = performance.now();
    const res = await this.#fetch(this.#url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.#token ? { authorization: `Bearer ${this.#token}` } : {}) },
      body: JSON.stringify(toWire(problem, this.#timeLimitS)),
      signal: AbortSignal.timeout((this.#timeLimitS + 10) * 1000),
    });
    if (!res.ok) throw new Error(`solver HTTP ${res.status}`);
    return fromWire(problem, (await res.json()) as WireResult, Math.round(performance.now() - started));
  }
}

/**
 * Uses OR-Tools when it is reachable and keeps the better of OR-Tools and
 * savings + 2-opt; any solver failure falls back to the heuristic, so
 * planning never stops because Python is missing.
 */
export class BestOfSolver implements CvrpSolver {
  readonly name: string;
  readonly #primary: CvrpSolver | null;
  readonly #fallback = new SavingsSolver();
  readonly #logger: Logger;
  readonly #ready: () => Promise<boolean>;
  #warned = false;

  constructor(options: { primary: CvrpSolver | null; ready?: () => Promise<boolean>; logger: Logger }) {
    this.#primary = options.primary;
    this.#ready = options.ready ?? (async () => options.primary !== null);
    this.#logger = options.logger;
    this.name = options.primary ? `${options.primary.name}+savings-2opt` : 'savings-2opt';
  }

  async solve(problem: CvrpProblem): Promise<CvrpSolution> {
    const heuristic = await this.#fallback.solve(problem);
    // Tiny problems are solved exactly enough by the heuristic; skip the process start-up.
    if (!this.#primary || problem.matrix.length <= 3 || !(await this.#ready())) return heuristic;
    try {
      const exact = await this.#primary.solve(problem);
      if (exact.cost <= heuristic.cost + 1e-6) return { ...exact, note: `savings + 2-opt cost ${Math.round(heuristic.cost)} s` };
      return { ...heuristic, note: `OR-Tools found ${Math.round(exact.cost)} s; heuristic was better` };
    } catch (error) {
      if (!this.#warned) this.#logger.warn('OR-Tools solver failed; using savings + 2-opt', { error: error instanceof Error ? error.message : String(error) });
      this.#warned = true;
      return { ...heuristic, status: 'fallback', note: 'OR-Tools unavailable; used savings + 2-opt' };
    }
  }
}
