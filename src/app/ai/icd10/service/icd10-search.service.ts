import {inject, injectable} from 'tsyringe';
import {env} from '../../../../lib/config/env';
import {TOKENS} from '../../../../lib/di/tokens';
import type {EmbeddingsClient} from '../../../../lib/llm-client/embeddings';
import {isLlmError} from '../../../../lib/llm-client/errors';
import type {Logger} from '../../../../lib/logger/logger';
import {normalizeQuery, toCodeLookupKey, toDottedCode} from '../code-pattern';
import type {Icd10Code} from '../entity/icd10-code.entity';
import {
  Icd10CatalogEmptyError,
  Icd10EmbeddingInvalidError,
  Icd10SearchDisabledError,
  Icd10SearchUnavailableError,
} from '../errors';
import * as repo from '../repository/icd10-code.repository';
import {ICD10_SPEND_GUARD} from '../tokens';
import type {Icd10SearchParams, Icd10SearchResult} from '../types';
import type {Icd10SpendGuardService} from './icd10-spend-guard.service';

// ICD-10 semantic search (docs/icd10/spec.md §4). The GUARD ORDER below is the load-bearing part:
//
//   kill switch → exact-code → catalog check → cache → breaker → reserve/embed/reconcile → kNN
//
// The exact-code path runs before the breaker and the budget because it needs neither: it is an
// indexed lookup that keeps working during a provider outage and even mid-ingest. The cache runs
// before the reservation because a hit spends nothing. The breaker runs before the reservation so
// an open breaker never touches the budget.
//
// Nothing here is clinical: the result is an advisory list a doctor reads. No Care core path may
// inject this service (ADR 0010's one-way edge, carried forward by ADR 0013).
@injectable()
export class Icd10SearchService {
  constructor(
    @inject(TOKENS.EmbeddingsClient) private readonly embeddings: EmbeddingsClient,
    @inject(ICD10_SPEND_GUARD) private readonly guard: Icd10SpendGuardService,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  async search(params: Icd10SearchParams): Promise<Icd10SearchResult> {
    if (!env.icd10.enabled) throw Icd10SearchDisabledError;

    const query = normalizeQuery(params.query);
    const limit = Math.min(params.limit, env.icd10.maxLimit);

    const codeKey = toCodeLookupKey(query);
    if (codeKey !== null) {
      // A code-shaped query that matches nothing returns an EMPTY exact result rather than falling
      // through to a semantic search: the caller asked a precise question, and a fuzzy list of
      // lookalike codes here is how a wrong code ends up on a record.
      const results = await this.exactCode(codeKey, limit, params.includeHeaders);
      return {query, mode: 'exact_code', results, cached: false, tokensSpent: 0};
    }

    // "Ingest never ran" and "provider down" are different 503s with different runbook fixes.
    if (!(await repo.hasEmbeddedCodes())) throw Icd10CatalogEmptyError;

    const cacheKey = this.guard.cacheKey(query);
    const cached = params.noCache ? null : await this.guard.getCachedEmbedding(cacheKey);
    if (cached) {
      return {query, mode: 'semantic', results: await this.knn(cached, limit, params.includeHeaders), cached: true, tokensSpent: 0};
    }

    if (await this.embeddings.isBreakerOpen()) throw Icd10SearchUnavailableError;

    const reservation = await this.guard.reserve(params.userId, 'search', query.length);
    let tokensSpent = 0;
    let vector: number[];
    try {
      const outcome = await this.embeddings.embedOne(query, params.correlationId);
      tokensSpent = outcome.usage.totalTokens;
      vector = outcome.vector;
    } catch (err) {
      // A failed call may still have been billed; dropping that would drift the counter DOWN.
      if (isLlmError(err) && err.usage) tokensSpent = err.usage.totalTokens;
      throw this.toPublicError(err, params.correlationId);
    } finally {
      // ALWAYS — otherwise a thrown error strands the whole reservation for the rest of the day.
      await this.guard.reconcile(reservation, tokensSpent);
    }

    if (!params.noCache) await this.guard.setCachedEmbedding(cacheKey, vector);
    const results = await this.knn(vector, limit, params.includeHeaders);
    this.logger.info('ICD-10 semantic search completed', {
      userId: params.userId,
      resultCount: results.length,
      tokensSpent,
      correlationId: params.correlationId,
    });
    return {query, mode: 'semantic', results, cached: false, tokensSpent};
  }

  // An exact hit plus its assignable children — looking up 'I21' and getting one unassignable
  // header row is technically correct and practically useless. A header itself is only returned
  // when explicitly asked for, so it never looks assignable.
  private async exactCode(codeKey: string, limit: number, includeHeaders: boolean): Promise<Icd10Code[]> {
    const dotted = toDottedCode(codeKey);
    const [exact, children] = await Promise.all([
      repo.findByCodeDotless(codeKey),
      repo.findChildren(dotted, limit, includeHeaders),
    ]);
    if (!exact) return children;
    const head = exact.isBillable || includeHeaders ? [exact] : [];
    return [...head, ...children.filter((c) => c.code !== exact.code)].slice(0, limit);
  }

  private knn(vector: number[], limit: number, includeHeaders: boolean): Promise<Icd10Code[]> {
    return repo.searchByEmbedding({embedding: vector, limit, includeHeaders, minScore: env.icd10.minScore});
  }

  // Provider internals never reach the client. A healthy provider returning an unusable vector is
  // a 502; every availability/config failure collapses to one 503 the caller cannot act on.
  private toPublicError(err: unknown, correlationId?: string): Error {
    if (isLlmError(err)) {
      return err.code === 'LlmOutputInvalid' ? Icd10EmbeddingInvalidError : Icd10SearchUnavailableError;
    }
    this.logger.error('ICD-10 search failed unexpectedly', {
      error: err instanceof Error ? err.name : 'unknown',
      correlationId,
    });
    return Icd10SearchUnavailableError;
  }
}
