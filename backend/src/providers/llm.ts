import type { Logger } from '../core/logger.ts';
import type { SourceHealth } from '../core/sourceHealth.ts';
import { fetchJson, UpstreamError, type FetchLike } from '../lib/http.ts';

/**
 * Provider-neutral structured-output interface. Agents ask for JSON that
 * matches a schema; they always validate the answer themselves (zod) and
 * never let model output bypass deterministic checks.
 */
export type LlmProviderId = 'gemini' | 'huggingface';

/** JSON-Schema subset (lower-case types) shared by every provider. */
export interface JsonSchema {
  type: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean';
  description?: string;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  required?: string[];
  enum?: string[];
  nullable?: boolean;
}

export interface LlmJsonRequest {
  system: string;
  user: string;
  schema: JsonSchema;
  maxTokens?: number;
}

export interface LlmJsonResult {
  json: unknown;
  provider: LlmProviderId;
  model: string;
  totalTokens: number | null;
}

export interface LlmProvider {
  readonly id: LlmProviderId;
  readonly label: string;
  readonly model: string;
  json(request: LlmJsonRequest): Promise<LlmJsonResult>;
}

/** Tries providers in order (Gemini first when configured), recording each call in source health. */
export class LlmRouter {
  readonly #providers: LlmProvider[];
  readonly #health: SourceHealth | null;
  readonly #logger: Logger | null;
  calls = 0;

  constructor(providers: LlmProvider[], options: { health?: SourceHealth; logger?: Logger } = {}) {
    this.#providers = providers;
    this.#health = options.health ?? null;
    this.#logger = options.logger ?? null;
  }

  get available(): boolean {
    return this.#providers.length > 0;
  }

  get providers(): readonly LlmProvider[] {
    return this.#providers;
  }

  async json(request: LlmJsonRequest): Promise<LlmJsonResult> {
    const errors: string[] = [];
    for (const provider of this.#providers) {
      this.calls++;
      try {
        const call = () => provider.json(request);
        return await (this.#health ? this.#health.track(provider.id, call) : call());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(message);
        this.#logger?.warn('language model call failed', { provider: provider.id, error: message });
      }
    }
    throw new Error(errors.length > 0 ? errors.join('; ') : 'No language model is configured');
  }
}

/** Hugging Face Inference Providers, OpenAI-compatible chat completions. */
export class HuggingFaceClient implements LlmProvider {
  readonly id = 'huggingface' as const;
  readonly model: string;
  readonly label: string;
  readonly #token: string;
  readonly #fetchImpl: FetchLike | undefined;
  readonly #timeoutMs: number;

  constructor(options: { token: string; model: string; fetchImpl?: FetchLike; timeoutMs?: number }) {
    this.#token = options.token;
    this.model = options.model;
    this.label = `Hugging Face (${options.model})`;
    this.#fetchImpl = options.fetchImpl;
    this.#timeoutMs = options.timeoutMs ?? 20_000;
  }

  async json(request: LlmJsonRequest): Promise<LlmJsonResult> {
    const raw = await fetchJson<{
      choices?: { message?: { content?: string | null } }[];
      usage?: { total_tokens?: number };
    }>('https://router.huggingface.co/v1/chat/completions', {
      upstream: 'huggingface',
      method: 'POST',
      fetchImpl: this.#fetchImpl,
      timeoutMs: this.#timeoutMs,
      headers: { authorization: `Bearer ${this.#token}` },
      body: {
        model: this.model,
        temperature: 0.1,
        max_tokens: request.maxTokens ?? 800,
        response_format: { type: 'json_object' },
        ...(this.model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {}),
        messages: [
          { role: 'system', content: `${request.system}\nRespond with a single JSON object matching this JSON Schema:\n${JSON.stringify(request.schema)}` },
          { role: 'user', content: request.user },
        ],
      },
    });
    const content = raw.choices?.[0]?.message?.content;
    if (!content) throw new UpstreamError('huggingface', 'response had no message content');
    return { json: parseJsonText(content, 'huggingface'), provider: 'huggingface', model: this.model, totalTokens: raw.usage?.total_tokens ?? null };
  }
}

/** Accepts bare JSON or JSON wrapped in a markdown code fence. */
export function parseJsonText(text: string, upstream: string): unknown {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/, '')
    .trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new UpstreamError(upstream, 'model output was not valid JSON');
  }
}

/** Gemini's responseSchema uses upper-case OpenAPI type names. */
export function toGeminiSchema(schema: JsonSchema): Record<string, unknown> {
  const out: Record<string, unknown> = { type: schema.type.toUpperCase() };
  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = schema.enum;
  if (schema.nullable) out.nullable = true;
  if (schema.required) out.required = schema.required;
  if (schema.items) out.items = toGeminiSchema(schema.items);
  if (schema.properties) out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, toGeminiSchema(v)]));
  return out;
}
