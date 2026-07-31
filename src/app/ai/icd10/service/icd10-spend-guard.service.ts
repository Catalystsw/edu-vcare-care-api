import {createHash} from 'crypto';
import {inject, injectable} from 'tsyringe';
import {env} from '../../../../lib/config/env';
import {TOKENS} from '../../../../lib/di/tokens';
import type {Logger} from '../../../../lib/logger/logger';
import {redis} from '../../../../lib/redis/redis';
import {withTimeout} from '../../../../pkg/utils/promise';
import {toMs, toSeconds, utcDateKey} from '../../../../pkg/utils/time';
import {
  Icd10AskDailyTokenBudgetExceededError,
  Icd10DailyTokenBudgetExceededError,
  Icd10GlobalTokenBudgetExceededError,
  Icd10SpendGuardUnavailableError,
} from '../errors';
import type {Icd10Surface, TokenReservation} from '../types';

// The sub-module's single Redis seam (docs/icd10/spec.md §7): the embedding token budget and the
// query-embedding cache.
//
// SEPARATE key namespace and budget from complaint parsing (`icd10:` vs `ai:`), per ADR 0013 —
// sharing counters would let a burst of code searches silently exhaust an unrelated patient-facing
// feature's daily budget.
//
// The asymmetry is deliberate (ADR 0012): FAIL CLOSED on reserve, best-effort on refund. A lost
// refund costs an over-conservative day that the TTL clears; a lost reserve costs unmetered spend.

const DAY_KEY_TTL_SEC = toSeconds(48, 'h');
const QUERY_CACHE_TTL_SEC = toSeconds(24, 'h');
// Bounds every Redis call: ioredis queues commands when Redis is unreachable, so an unbounded
// await would hang the request instead of failing closed.
const REDIS_OP_TIMEOUT_MS = toMs(1, 's');

// Charged before each embedding call. The DTO caps a query at 200 chars, so this is always >=
// actual and the budget can never be overshot by the boundary request.
export const WORST_CASE_QUERY_TOKENS = 120;

// Worst case for one RAG call: instructions + 10 rendered candidates + a 1,000-char note + the
// bounded answer. Deliberately generous — a reservation that is too SMALL lets the boundary request
// overshoot the budget, which is the one direction that must not happen.
// DERIVED, not a literal: instructions + rendered candidates + the note + the bounded answer, with
// headroom for the client's one accumulated retry. A hard-coded 4,000 under-charged at the schema
// maxima (25 candidates x 2,000 output tokens), which is the one direction a reservation must never
// be wrong in — the boundary request would overshoot the daily budget.
export function worstCaseAskTokens(_queryChars = 0): number {
  const PROMPT_OVERHEAD = 600;
  const TOKENS_PER_CANDIDATE = 40;
  const NOTE_TOKENS = 400;
  const RETRY_FACTOR = 2;
  return (
    (PROMPT_OVERHEAD + env.icd10.askCandidates * TOKENS_PER_CANDIDATE + NOTE_TOKENS + env.icd10.askMaxOutputTokens) *
    RETRY_FACTOR
  );
}

// Per-surface key family, worst case and budgets. `budgets()` is a function, not a value, so the
// env is read at reserve time rather than frozen at module load.
const SURFACES = {
  search: {
    family: 'tok',
    // ~2 chars per token is a deliberate over-estimate (English averages ~4), so the reservation
    // stays >= actual even for CJK text, which tokenizes far denser than Latin script.
    worstCase: (queryChars: number) => Math.max(WORST_CASE_QUERY_TOKENS, Math.ceil(queryChars / 2) + 40),
    budgets: () => ({
      global: env.embeddings.globalDailyTokenBudget,
      user: env.embeddings.userDailyTokenBudget,
    }),
  },
  ask: {
    family: 'asktok',
    worstCase: worstCaseAskTokens,
    budgets: () => ({
      global: env.icd10.askGlobalDailyTokenBudget,
      user: env.icd10.askUserDailyTokenBudget,
    }),
  },
} as const;

@injectable()
export class Icd10SpendGuardService {
  constructor(@inject(TOKENS.Logger) private readonly logger: Logger) {}

  // Charge the worst case to both counters in one MULTI, then check the returned totals. Reserving
  // BEFORE the call is what makes the budget a bound rather than an observation.
  //
  // `surface` gives each ICD-10 feature its OWN key family and budgets. Search spends ~20 embedding
  // tokens per call; ask spends ~2,000 chat tokens. Sharing one counter would let a handful of ask
  // calls exhaust a doctor's search quota for the day, taking down the cheap feature to pay for the
  // expensive one.
  //
  // `queryChars` sizes the SEARCH reservation to the text actually being embedded. The flat 120 was
  // justified by /search's 200-char DTO cap — but the ask path routes a 1,000-char clinical note
  // through the same retrieval call, where 120 under-reserves by roughly half. Under-reserving is
  // the one direction the whole reserve-before-call design exists to prevent.
  async reserve(
    userId: number,
    surface: Icd10Surface = 'search',
    queryChars = 0,
  ): Promise<TokenReservation> {
    const day = utcDateKey();
    const {family, worstCase} = SURFACES[surface];
    const reserved = worstCase(queryChars);
    const reservation: TokenReservation = {
      globalKey: `icd10:${family}:global:${day}`,
      userKey: `icd10:${family}:user:${userId}:${day}`,
      reserved,
      surface,
    };

    let globalTotal: number;
    let userTotal: number;
    try {
      // `EXPIRE … NX` arms the TTL once, so later increments never extend the day window.
      const results = await withTimeout(
        redis
          .multi()
          .incrby(reservation.globalKey, reservation.reserved)
          .expire(reservation.globalKey, DAY_KEY_TTL_SEC, 'NX')
          .incrby(reservation.userKey, reservation.reserved)
          .expire(reservation.userKey, DAY_KEY_TTL_SEC, 'NX')
          .exec(),
        REDIS_OP_TIMEOUT_MS,
      );
      if (!results) throw new Error('MULTI aborted');
      for (const [err] of results) if (err) throw err;
      globalTotal = Number(results[0][1]);
      userTotal = Number(results[2][1]);
      if (!Number.isFinite(globalTotal) || !Number.isFinite(userTotal)) throw new Error('non-numeric counter');
    } catch (err) {
      // FAIL CLOSED — an unmetered endpoint that spends money is worse than an unavailable one.
      this.logger.error('ICD-10 spend guard reserve failed (fail-closed)', {
        error: err instanceof Error ? err.message : String(err),
      });
      throw Icd10SpendGuardUnavailableError;
    }

    // Both rejections release the reservation first, so a rejected request leaves no residue.
    const budgets = SURFACES[surface].budgets();
    if (globalTotal > budgets.global) {
      await this.release(reservation);
      this.logger.warn('ICD-10 global daily token budget exceeded', {surface, globalTotal});
      throw Icd10GlobalTokenBudgetExceededError;
    }
    if (userTotal > budgets.user) {
      await this.release(reservation);
      this.logger.warn('ICD-10 user daily token budget exceeded', {surface, userId, userTotal});
      // Surface-specific, so a client that is out of assistant quota can tell that plain search
      // still works — which is the whole reason the two counters are separate.
      throw surface === 'ask' ? Icd10AskDailyTokenBudgetExceededError : Icd10DailyTokenBudgetExceededError;
    }
    return reservation;
  }

  // Always called in the caller's `finally`. delta > 0 refunds the unused reservation; delta < 0
  // records an honest overspend. Best-effort: a Redis failure here must not fail a search that
  // already succeeded. `actual` is 0 for a pre-provider failure and for a cache hit.
  async reconcile(reservation: TokenReservation, actualTokens: number): Promise<void> {
    const delta = reservation.reserved - Math.max(0, Math.trunc(actualTokens));
    if (delta === 0) return;
    try {
      const pipeline = redis.pipeline();
      const op = delta > 0 ? 'decrby' : 'incrby';
      pipeline[op](reservation.globalKey, Math.abs(delta));
      pipeline[op](reservation.userKey, Math.abs(delta));
      await withTimeout(pipeline.exec(), REDIS_OP_TIMEOUT_MS);
    } catch (err) {
      this.logger.warn('ICD-10 spend guard reconcile failed (best-effort)', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async release(reservation: TokenReservation): Promise<void> {
    await this.reconcile(reservation, 0);
  }

  // Keyed by sha256 of the normalized query, NEVER the text: Redis keys are enumerable, and a
  // doctor's query is as clinically identifying as a complaint (ADR 0011).
  //
  // Model and dimensions are in the key — without them, changing either would serve vectors from
  // the old space against an index built in the new one, silently and undetectably.
  cacheKey(normalizedQuery: string): string {
    const digest = createHash('sha256').update(normalizedQuery, 'utf8').digest('hex');
    return `icd10:q:${env.embeddings.model}:${env.embeddings.dimensions}:${digest}`;
  }

  // Any failure degrades to a MISS, costing one provider call. The cache is a cost optimization,
  // never a correctness dependency.
  async getCachedEmbedding(key: string): Promise<number[] | null> {
    try {
      const raw = await withTimeout(redis.get(key), REDIS_OP_TIMEOUT_MS);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.length !== env.embeddings.dimensions) return null;
      return parsed.every((n) => typeof n === 'number' && Number.isFinite(n)) ? (parsed as number[]) : null;
    } catch {
      return null;
    }
  }

  async setCachedEmbedding(key: string, vector: number[]): Promise<void> {
    try {
      await withTimeout(redis.set(key, JSON.stringify(vector), 'EX', QUERY_CACHE_TTL_SEC), REDIS_OP_TIMEOUT_MS);
    } catch {
      // A failed write only costs a future cache miss.
    }
  }
}
