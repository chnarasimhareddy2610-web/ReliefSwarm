import { z } from 'zod';
import { fetchJson, UpstreamError, type FetchLike } from '../lib/http.ts';
import { toGeminiSchema, type LlmJsonRequest, type LlmJsonResult, type LlmProvider } from './llm.ts';

/**
 * Minimal server-side Gemini client (Generative Language REST API).
 * The key travels in the `x-goog-api-key` header and never reaches the browser.
 * Callers must validate the returned JSON against their own schema.
 */
const ResponseSchema = z.object({
  candidates: z.array(z.object({ content: z.object({ parts: z.array(z.object({ text: z.string().optional() })) }).optional() })).min(1),
  usageMetadata: z.object({ totalTokenCount: z.number().optional() }).optional(),
});

export interface GeminiJsonRequest {
  systemInstruction: string;
  userContent: string;
  /** OpenAPI-subset schema understood by Gemini's structured output. */
  responseSchema: Record<string, unknown>;
  maxOutputTokens?: number;
}

export interface GeminiJsonResult {
  json: unknown;
  model: string;
  totalTokens: number | null;
}

export class GeminiClient implements LlmProvider {
  readonly id = 'gemini' as const;
  readonly model: string;
  readonly label: string;
  readonly #apiKey: string;
  readonly #fetchImpl: FetchLike | undefined;
  readonly #timeoutMs: number;

  constructor(options: { apiKey: string; model: string; fetchImpl?: FetchLike; timeoutMs?: number }) {
    this.#apiKey = options.apiKey;
    this.model = options.model;
    this.label = `Gemini (${options.model})`;
    this.#fetchImpl = options.fetchImpl;
    this.#timeoutMs = options.timeoutMs ?? 15_000;
  }

  /** Provider-neutral entry point used by the LLM router. */
  async json(request: LlmJsonRequest): Promise<LlmJsonResult> {
    const result = await this.generateJson({
      systemInstruction: request.system,
      userContent: request.user,
      responseSchema: toGeminiSchema(request.schema),
      maxOutputTokens: request.maxTokens,
    });
    return { json: result.json, provider: 'gemini', model: result.model, totalTokens: result.totalTokens };
  }

  async generateJson(request: GeminiJsonRequest): Promise<GeminiJsonResult> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    const generationConfig: Record<string, unknown> = {
      temperature: 0.2,
      maxOutputTokens: request.maxOutputTokens ?? 600,
      responseMimeType: 'application/json',
      responseSchema: request.responseSchema,
    };
    // Flash models think by default; short structured extraction does not need it.
    if (this.model.startsWith('gemini-2.5-flash')) generationConfig.thinkingConfig = { thinkingBudget: 0 };
    else if (/^gemini-3/.test(this.model)) generationConfig.thinkingConfig = { thinkingLevel: 'minimal' };

    const raw = await fetchJson(url, {
      upstream: 'gemini',
      method: 'POST',
      fetchImpl: this.#fetchImpl,
      timeoutMs: this.#timeoutMs,
      headers: { 'x-goog-api-key': this.#apiKey },
      body: {
        systemInstruction: { parts: [{ text: request.systemInstruction }] },
        contents: [{ role: 'user', parts: [{ text: request.userContent }] }],
        generationConfig,
      },
    });

    const parsed = ResponseSchema.safeParse(raw);
    const text = parsed.success ? parsed.data.candidates[0]?.content?.parts.map((p) => p.text ?? '').join('') : undefined;
    if (!parsed.success || !text) throw new UpstreamError('gemini', 'response had no text candidate');
    try {
      return { json: JSON.parse(text), model: this.model, totalTokens: parsed.data.usageMetadata?.totalTokenCount ?? null };
    } catch {
      throw new UpstreamError('gemini', 'candidate text was not valid JSON');
    }
  }
}
