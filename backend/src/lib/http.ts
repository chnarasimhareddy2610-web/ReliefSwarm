export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export class UpstreamError extends Error {
  readonly upstream: string;
  readonly status: number | null;

  constructor(upstream: string, message: string, status: number | null = null) {
    super(`${upstream}: ${message}`);
    this.name = 'UpstreamError';
    this.upstream = upstream;
    this.status = status;
  }
}

export interface FetchJsonOptions<T = unknown> {
  /** Short provider name used in error messages (never the URL, which may contain a key). */
  upstream: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  headers?: Record<string, string>;
  method?: 'GET' | 'POST';
  body?: unknown;
  /** Value to return when the upstream answers 2xx with an empty body. */
  emptyAs?: T;
}

/**
 * GET/POST JSON with a hard timeout. Errors are normalised to `UpstreamError`
 * and never include the request URL, so API keys cannot leak into logs.
 */
export async function fetchJson<T = unknown>(url: string | URL, options: FetchJsonOptions<T>): Promise<T> {
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: options.method ?? 'GET',
      headers: {
        accept: 'application/json',
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...options.headers,
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
    });
  } catch (error) {
    const reason = error instanceof Error && error.name === 'TimeoutError' ? 'request timed out' : 'network error';
    throw new UpstreamError(options.upstream, reason);
  }
  if (!response.ok) {
    throw new UpstreamError(options.upstream, `HTTP ${response.status}`, response.status);
  }
  const text = await response.text();
  if (text.trim() === '' && options.emptyAs !== undefined) return options.emptyAs;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new UpstreamError(options.upstream, 'response was not valid JSON', response.status);
  }
}

/** Runs `worker` over `items` with at most `limit` in flight, preserving order. */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}
