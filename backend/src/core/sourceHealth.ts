export type SourceKind = 'weather' | 'river' | 'hazard-feed' | 'llm' | 'solver' | 'simulation';

export interface SourceStatus {
  id: string;
  label: string;
  kind: SourceKind;
  /** Whether credentials/config allow this source to be used at all. */
  configured: boolean;
  note: string | null;
  state: 'idle' | 'ok' | 'error' | 'not-configured';
  calls: number;
  failures: number;
  last_success_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
  last_latency_ms: number | null;
}

/** Records call outcomes per upstream so the UI can show what is live and what is failing. */
export class SourceHealth {
  readonly #sources = new Map<string, SourceStatus>();
  readonly #now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.#now = now;
  }

  register(id: string, label: string, kind: SourceKind, configured = true, note: string | null = null): void {
    this.#sources.set(id, {
      id,
      label,
      kind,
      configured,
      note,
      state: configured ? 'idle' : 'not-configured',
      calls: 0,
      failures: 0,
      last_success_at: null,
      last_error: null,
      last_error_at: null,
      last_latency_ms: null,
    });
  }

  async track<T>(id: string, task: () => Promise<T>): Promise<T> {
    const status = this.#sources.get(id);
    const started = performance.now();
    try {
      const result = await task();
      if (status) {
        status.calls++;
        status.state = 'ok';
        status.last_success_at = this.#now().toISOString();
        status.last_latency_ms = Math.round(performance.now() - started);
      }
      return result;
    } catch (error) {
      if (status) {
        status.calls++;
        status.failures++;
        status.state = 'error';
        status.last_error = error instanceof Error ? error.message : String(error);
        status.last_error_at = this.#now().toISOString();
        status.last_latency_ms = Math.round(performance.now() - started);
      }
      throw error;
    }
  }

  list(): SourceStatus[] {
    return [...this.#sources.values()].map((s) => ({ ...s }));
  }
}
