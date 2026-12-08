import { randomUUID } from 'node:crypto';

export type AgentId = 'weather-hazard' | 'demand-priority' | 'supplier' | 'routing' | 'fleet' | 'procurement' | 'coordinator';

/**
 * The agent contract's result envelope (blueprint §4): what ran, why, how
 * long it took, what it concluded, and which state version it saw. Reasons
 * are short operator-facing sentences, not hidden chain of thought.
 */
export interface AgentRunRecord {
  run_id: string;
  agent: AgentId;
  trigger: string;
  correlation_id: string | null;
  started_at: string;
  duration_ms: number;
  status: 'ok' | 'partial' | 'failed';
  summary: string;
  facts: string[];
  state_version: number;
}

/** Bounded per-agent history of runs, shared by every agent. */
export class AgentLog {
  readonly #runs = new Map<AgentId, AgentRunRecord[]>();
  readonly #limit: number;

  constructor(limit = 25) {
    this.#limit = limit;
  }

  /** Times `work` and records its outcome; failures are recorded and re-thrown. */
  run<T>(
    agent: AgentId,
    meta: { trigger: string; correlation_id?: string | null; state_version: () => number; now: () => Date },
    work: () => { value: T; status?: AgentRunRecord['status']; summary: string; facts?: string[] },
  ): T {
    const started = performance.now();
    const startedAt = meta.now().toISOString();
    try {
      const out = work();
      this.record({
        run_id: randomUUID(),
        agent,
        trigger: meta.trigger,
        correlation_id: meta.correlation_id ?? null,
        started_at: startedAt,
        duration_ms: Math.round((performance.now() - started) * 10) / 10,
        status: out.status ?? 'ok',
        summary: out.summary,
        facts: out.facts ?? [],
        state_version: meta.state_version(),
      });
      return out.value;
    } catch (error) {
      this.record({
        run_id: randomUUID(),
        agent,
        trigger: meta.trigger,
        correlation_id: meta.correlation_id ?? null,
        started_at: startedAt,
        duration_ms: Math.round((performance.now() - started) * 10) / 10,
        status: 'failed',
        summary: error instanceof Error ? error.message : String(error),
        facts: [],
        state_version: meta.state_version(),
      });
      throw error;
    }
  }

  record(run: AgentRunRecord): void {
    const list = this.#runs.get(run.agent) ?? [];
    list.unshift(run);
    if (list.length > this.#limit) list.length = this.#limit;
    this.#runs.set(run.agent, list);
  }

  recent(agent: AgentId): AgentRunRecord[] {
    return [...(this.#runs.get(agent) ?? [])];
  }

  last(agent: AgentId): AgentRunRecord | null {
    return this.#runs.get(agent)?.[0] ?? null;
  }

  clear(): void {
    this.#runs.clear();
  }
}
