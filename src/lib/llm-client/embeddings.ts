import OpenAI from 'openai';
import {inject, injectable} from 'tsyringe';
import {env} from '../config/env';
import {TOKENS} from '../di/tokens';
import type {Logger} from '../logger/logger';
import {LlmBreaker} from './breaker';
import {LlmBreakerOpenError, llmMisconfigured, llmOutputInvalid, llmUnavailable} from './errors';
import {toSafeLogFields} from './sanitize';
import type {BreakerSnapshot, EmbedOutcome} from './types';

// The EMBEDDINGS half of the provider seam (docs/icd10/spec.md §4, ADR 0013).
//
// It lives in `lib/llm-client/` rather than a new folder because ADR 0010 makes "this is the ONLY
// folder that imports `openai`" binding, enforced by an architectural test. The folder name reads
// slightly off for an embeddings client; that wart is cheaper than weakening the invariant.
//
// A separate class with its OWN breaker, not a method on LlmClient: chat and embeddings are
// different backends, and an outage in one must not take the other down.
//
// Deliberately simpler than LlmClient: NO bespoke retry. Embeddings are called from a cached read
// path (one extra request costs a cache miss) and from an offline script that can just be re-run,
// so a single bounded attempt plus the shared breaker is the whole policy.

// The vector width `icd10_codes.embedding` is declared at. Exported so the ingest script, the SQL
// cast and this client all read ONE number.
export const EMBEDDING_DIMENSIONS = 1536;
export const EMBEDDING_BATCH_SIZE = 512;
const MAX_INPUT_CHARS = 8_000;

@injectable()
export class EmbeddingsClient {
  // Built lazily, so an ICD10_SEARCH_ENABLED=false deployment never needs a key.
  private sdk: OpenAI | null = null;
  private readonly breaker = new LlmBreaker();

  constructor(@inject(TOKENS.Logger) private readonly logger: Logger) {}

  async embedOne(text: string, correlationId?: string): Promise<{vector: number[]; usage: {totalTokens: number}}> {
    const {vectors, usage} = await this.embedBatch([text], correlationId);
    const vector = vectors[0];
    if (!vector) throw llmOutputInvalid();
    return {vector, usage};
  }

  // Embeds a batch, returning vectors IN INPUT ORDER.
  async embedBatch(texts: string[], correlationId?: string): Promise<EmbedOutcome> {
    if (texts.length === 0) {
      return {vectors: [], usage: {totalTokens: 0}, model: env.embeddings.model, latencyMs: 0};
    }
    this.assertInputs(texts, correlationId);
    if (!(await this.breaker.allow())) throw LlmBreakerOpenError;

    const startedAt = Date.now();
    try {
      const response = await this.client().embeddings.create(
        {
          model: env.embeddings.model,
          input: texts,
          // Sent EXPLICITLY (3-large natively emits 3072) so the returned width always matches the
          // halfvec(1536) column.
          dimensions: env.embeddings.dimensions,
          encoding_format: 'float',
        },
        {timeout: env.embeddings.timeoutMs},
      );
      await this.breaker.onSuccess();

      return {
        vectors: this.toVectors(response.data, texts.length, correlationId),
        usage: {totalTokens: Math.max(0, Math.trunc(response.usage?.total_tokens ?? 0))},
        model: response.model ?? env.embeddings.model,
        latencyMs: Date.now() - startedAt,
      };
    } catch (err) {
      throw await this.toLlmError(err, correlationId);
    }
  }

  // Ops/read-only. Never wired into /api/health — provider availability is not readiness.
  breakerState(): BreakerSnapshot {
    return this.breaker.snapshot();
  }

  // Consumes no half-open probe slot, so the service can short-circuit before reserving tokens.
  async isBreakerOpen(): Promise<boolean> {
    return this.breaker.isOpen();
  }

  private assertInputs(texts: string[], correlationId?: string): void {
    const bad =
      texts.length > EMBEDDING_BATCH_SIZE ||
      texts.some((t) => typeof t !== 'string' || t.length === 0 || t.length > MAX_INPUT_CHARS);
    if (bad) {
      // A caller bug, not a provider problem — fail before spending anything.
      this.logger.error('Embedding input rejected at the seam', {
        provider: 'openai',
        batchSize: texts.length,
        correlationId,
      });
      throw llmMisconfigured();
    }
  }

  // Right count, right order, right width, all finite. A vector failing any of these is a 502 —
  // never silently zero-filled, which would poison the index while every query still "worked".
  //
  // Re-sorting by the provider's `index` is not paranoia: the API does not promise arrival order,
  // and a permuted batch attaches every vector to the wrong ICD-10 code.
  private toVectors(
    data: Array<{embedding?: unknown; index?: unknown}> | undefined,
    expected: number,
    correlationId?: string,
  ): number[][] {
    const out = new Array<number[] | undefined>(expected);
    if (!Array.isArray(data) || data.length !== expected) {
      this.logger.warn('Embedding response had the wrong item count', {
        provider: 'openai',
        expected,
        received: Array.isArray(data) ? data.length : 0,
        correlationId,
      });
      throw llmOutputInvalid();
    }

    for (const item of data) {
      const i = item.index;
      const vector = item.embedding;
      if (
        typeof i !== 'number' ||
        !Number.isInteger(i) ||
        i < 0 ||
        i >= expected ||
        out[i] !== undefined ||
        !Array.isArray(vector) ||
        vector.length !== env.embeddings.dimensions ||
        !vector.every((n) => typeof n === 'number' && Number.isFinite(n))
      ) {
        this.logger.warn('Embedding response was unusable', {
          provider: 'openai',
          expected,
          correlationId,
        });
        throw llmOutputInvalid();
      }
      out[i] = vector as number[];
    }
    return out as number[][];
  }

  // A 4xx is deterministic (bad key, unknown model, rejected `dimensions`) — ops must fix it, and
  // it says nothing about availability. Everything else is an availability failure the breaker
  // counts. Our own validation errors pass through untouched: the provider was healthy.
  private async toLlmError(err: unknown, correlationId?: string): Promise<unknown> {
    const code = (err as {code?: unknown})?.code;
    if (code === 'LlmOutputInvalid' || code === 'LlmMisconfigured') return err;

    const safe = toSafeLogFields(err);
    const status = safe.providerStatus;
    if (status !== undefined && status >= 400 && status < 500 && status !== 429) {
      this.breaker.onNeutral();
      this.logger.error('Embedding provider rejected the request (configuration)', {...safe, correlationId});
      return llmMisconfigured();
    }

    await this.breaker.onAvailabilityFailure();
    this.logger.warn('Embedding call failed (availability)', {...safe, correlationId});
    return llmUnavailable();
  }

  // `maxRetries: 0` is MANDATORY — a hidden SDK retry storm would multiply spend behind the token
  // budget's back.
  private client(): OpenAI {
    this.sdk ??= new OpenAI({
      apiKey: env.openai.key,
      baseURL: env.openai.baseUrl,
      timeout: env.embeddings.timeoutMs,
      maxRetries: 0,
    });
    return this.sdk;
  }
}
