import {inject, injectable} from 'tsyringe';
import {env} from '../../../lib/config/env';
import {TOKENS} from '../../../lib/di/tokens';
import type {Logger} from '../../../lib/logger/logger';
import {redis} from '../../../lib/redis/redis';
import {withTimeout} from '../../../pkg/utils/promise';
import {toMs, toSeconds, utcDateKey} from '../../../pkg/utils/time';
import {
  AiDailyTokenBudgetExceededError,
  AiGlobalTokenBudgetExceededError,
  AiSpendGuardUnavailableError,
} from '../errors';
import {CATALOG_CACHE_TTL_SEC, COMPLAINT_PARSE_PROMPT_VERSION} from '../prompt/complaint-parse.prompt';
import type {CachedComplaintParse, ComplaintParseOutput, TokenReservation} from '../types';

// The module's SINGLE Redis seam (ai spec §7, ADR 0012). Uses lib/redis directly — the same
// precedent as lib/http/rate-limit.ts — because INCRBY/DECRBY are not on ICacheProvider, and keeping
// all four key families in one file makes the module's Redis surface auditable at a glance.
//
// It owns three things:
//   1. the TOKEN BUDGET — a two-phase reserve-worst-case → reconcile-actual algorithm that FAILS
//      CLOSED (a request-count quota is a poor spend proxy, and post-hoc counting lets the boundary
//      request overshoot);
//   2. the CONTENT-HASH cache — "identical complaint ⇒ zero spend";
//   3. the PROMPT CATALOG cache — the specialty list injected into the instructions.
//
// THE ASYMMETRY IS DELIBERATE: fail CLOSED on reserve, BEST-EFFORT on refund. The worst case of a
// lost refund is an over-conservative remainder of the day, which the 48h TTL clears. The worst case
// of a lost reserve is UNMETERED SPEND.
const DAY_KEY_TTL_SEC = toSeconds(48, 'h');
const CONTENT_CACHE_TTL_SEC = toSeconds(24, 'h');
const CONTENT_CACHE_PREFIX = 'ai:hash:';
const CATALOG_CACHE_KEY = 'ai:catalog:slugs';
// Hard ceiling on EVERY Redis operation here. `ioredis` queues commands and retries the CONNECTION
// when Redis is unreachable, so an unbounded `await` would not "fail closed" at all — it would HANG
// the request for tens of seconds before the error surfaced. Bounding it is what makes fail-closed
// actually fail, and keeps a best-effort cache read from becoming the slowest thing in the request.
// A healthy Redis answers in ~1ms, so this is a ceiling, never a normal-path cost.
const REDIS_OP_TIMEOUT_MS = toMs(1, 's');

@injectable()
export class AiSpendGuardService {
  constructor(@inject(TOKENS.Logger) private readonly logger: Logger) {}

  // ── Reserve (BEFORE any provider call) ──────────────────────────────────────────────────────
  //
  // Charges the WORST CASE to both counters in one MULTI, then evaluates the returned totals —
  // global first, then user. Reserving before the call is what makes rule 6 true: the budget is
  // never exceeded, INCLUDING by the boundary request, because that request is rejected at reserve
  // rather than discovered afterwards.
  //
  // Throws:
  //   • AiSpendGuardUnavailable (503) on ANY Redis error — fail closed, no provider call;
  //   • AiGlobalTokenBudgetExceeded (503) — a platform cap, not the caller's fault;
  //   • AiDailyTokenBudgetExceeded (429) — the caller's own quota, retry tomorrow.
  // The last two RELEASE the reservation first, so a rejected request leaves no residue.
  async reserve(userId: number, worstCase: number): Promise<TokenReservation> {
    const day = utcDateKey();
    const reservation: TokenReservation = {
      globalKey: `ai:tok:global:${day}`,
      userKey: `ai:tok:user:${userId}:${day}`,
      reserved: worstCase,
    };

    let globalTotal: number;
    let userTotal: number;
    try {
      // `EXPIRE … NX` sets the TTL exactly once, so later increments never extend the day window.
      const results = await withTimeout(
        redis
          .multi()
          .incrby(reservation.globalKey, worstCase)
          .expire(reservation.globalKey, DAY_KEY_TTL_SEC, 'NX')
          .incrby(reservation.userKey, worstCase)
          .expire(reservation.userKey, DAY_KEY_TTL_SEC, 'NX')
          .exec(),
        REDIS_OP_TIMEOUT_MS,
      );

      if (!results) throw new Error('MULTI aborted');
      for (const [err] of results) {
        if (err) throw err;
      }
      globalTotal = Number(results[0][1]);
      userTotal = Number(results[2][1]);
      if (!Number.isFinite(globalTotal) || !Number.isFinite(userTotal)) {
        throw new Error('non-numeric counter');
      }
    } catch (err) {
      // FAIL CLOSED. An unmetered LLM endpoint is worse than an unavailable one.
      this.logger.error('AI spend guard reserve failed (fail-closed)', {
        error: err instanceof Error ? err.message : String(err),
      });
      throw AiSpendGuardUnavailableError;
    }

    if (globalTotal > env.ai.globalDailyTokenBudget) {
      await this.release(reservation);
      this.logger.warn('AI global daily token budget exceeded', {
        globalTotal,
        budget: env.ai.globalDailyTokenBudget,
        worstCase,
      });
      throw AiGlobalTokenBudgetExceededError;
    }

    if (userTotal > env.ai.userDailyTokenBudget) {
      await this.release(reservation);
      this.logger.warn('AI user daily token budget exceeded', {
        userId,
        userTotal,
        budget: env.ai.userDailyTokenBudget,
        worstCase,
      });
      throw AiDailyTokenBudgetExceededError;
    }

    return reservation;
  }

  // ── Reconcile (ALWAYS, in the caller's `finally`) ───────────────────────────────────────────
  //
  // `actualTotalTokens` is the provider's `usage.total_tokens` — the figure actually charged; with
  // prompt caching it diverges from input+output, so the sum would under- or over-report. It is `0`
  // for a pre-provider failure (nothing was spent) and for anything the provider never billed.
  //
  //   delta > 0 → DECRBY both (refund the overshoot)
  //   delta < 0 → INCRBY both (HONEST OVERSPEND: the provider billed more than our worst case, e.g.
  //               reasoning tokens — recording it is the point of measuring spend at all)
  //
  // BEST-EFFORT: a Redis failure here is logged at warn and never fails the request.
  async reconcile(reservation: TokenReservation, actualTotalTokens: number): Promise<void> {
    const actual = Math.max(0, Math.trunc(actualTotalTokens));
    const delta = reservation.reserved - actual;
    if (delta === 0) return;

    try {
      const pipeline = redis.pipeline();
      if (delta > 0) {
        pipeline.decrby(reservation.globalKey, delta);
        pipeline.decrby(reservation.userKey, delta);
      } else {
        pipeline.incrby(reservation.globalKey, -delta);
        pipeline.incrby(reservation.userKey, -delta);
      }
      await withTimeout(pipeline.exec(), REDIS_OP_TIMEOUT_MS);
    } catch (err) {
      // Over-conservative until the 48h TTL clears the key — visible, bounded, and never a failure
      // the caller sees.
      this.logger.warn('AI spend guard reconcile failed (best-effort)', {
        reserved: reservation.reserved,
        actual,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Give the whole reservation back — used when a budget check rejects the request, so a rejected
  // caller is not also charged for the attempt.
  private async release(reservation: TokenReservation): Promise<void> {
    await this.reconcile(reservation, 0);
  }

  // ── Content-hash cache (`ai:hash:<sha256>`) ─────────────────────────────────────────────────
  //
  // Checked BEFORE reserve, so a hit costs zero tokens and makes no provider call. It stores only the
  // validated output plus the model and prompt version — no user id, no inference id, no text. Keyed
  // by a hash of text the caller already possesses, so it is not enumerable and leaks nothing across
  // users; that is what makes a single GLOBAL cache acceptable.
  //
  // Invalidated implicitly by `promptVersion`: an entry from an older prompt is a MISS, because a
  // prompt change must not serve stale structure. A Redis failure is also a miss (degrade, never
  // fail) — the request simply pays for a fresh parse.
  async readCachedOutput(inputSha256: string): Promise<CachedComplaintParse | null> {
    try {
      const raw = await withTimeout(
        redis.get(`${CONTENT_CACHE_PREFIX}${inputSha256}`),
        REDIS_OP_TIMEOUT_MS,
      );
      if (!raw) return null;
      const entry = JSON.parse(raw) as CachedComplaintParse;
      if (entry.promptVersion !== COMPLAINT_PARSE_PROMPT_VERSION) return null;
      if (!entry.output || typeof entry.output !== 'object' || typeof entry.model !== 'string') {
        return null;
      }
      return entry;
    } catch (err) {
      this.logger.warn('AI content cache read failed; treating as miss', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  // ONLY successes are cached, so a transient failure is never sticky. `cached` is forced to false in
  // the stored payload: the flag describes how a given REQUEST was served, not the entry itself.
  async writeCachedOutput(
    inputSha256: string,
    output: ComplaintParseOutput,
    model: string,
  ): Promise<void> {
    const entry: CachedComplaintParse = {
      output: {...output, cached: false},
      model,
      promptVersion: COMPLAINT_PARSE_PROMPT_VERSION,
    };
    try {
      await withTimeout(
        redis.set(
          `${CONTENT_CACHE_PREFIX}${inputSha256}`,
          JSON.stringify(entry),
          'EX',
          CONTENT_CACHE_TTL_SEC,
        ),
        REDIS_OP_TIMEOUT_MS,
      );
    } catch (err) {
      this.logger.warn('AI content cache write failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ── Prompt catalog cache (`ai:catalog:slugs`) ───────────────────────────────────────────────
  // The rendered `slug — name` lines injected into the instructions. A miss (or any Redis failure)
  // returns null and the caller re-reads the catalog through the specialties SERVICE; if that fails
  // too, the section is emitted empty — degrade, never fail (ai spec §5.3).
  async readCatalogLines(): Promise<string[] | null> {
    try {
      const raw = await withTimeout(redis.get(CATALOG_CACHE_KEY), REDIS_OP_TIMEOUT_MS);
      if (!raw) return null;
      const lines = JSON.parse(raw) as unknown;
      if (!Array.isArray(lines) || !lines.every((l) => typeof l === 'string')) return null;
      return lines as string[];
    } catch (err) {
      this.logger.warn('AI catalog cache read failed; re-reading catalog', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  async writeCatalogLines(lines: string[]): Promise<void> {
    try {
      await withTimeout(
        redis.set(CATALOG_CACHE_KEY, JSON.stringify(lines), 'EX', CATALOG_CACHE_TTL_SEC),
        REDIS_OP_TIMEOUT_MS,
      );
    } catch (err) {
      this.logger.warn('AI catalog cache write failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
