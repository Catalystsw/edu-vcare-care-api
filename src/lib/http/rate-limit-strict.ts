import type {NextFunction, Request, Response} from 'express';
import {AppError} from '../error/AppError';
import {logger} from '../logger/logger';
import {redis} from '../redis/redis';
import {withTimeout} from '../../pkg/utils/promise';
import {toMs} from '../../pkg/utils/time';
import type {RateLimitStrictOptions} from './types';

// Hard ceiling on EVERY Redis operation here — the same bound the AI spend guard and the LLM
// breaker apply. `ioredis` QUEUES commands and retries the CONNECTION, so a Redis that is TCP-
// connected but not answering (failover, a blocking command, a blackholed route) does not fail
// fast: an unbounded `await` parks the request in the FIRST middleware for tens of seconds. Since
// this limiter runs before the service, that hang also means none of the bounded fail-closed paths
// behind it are ever reached. "Fail closed" that hangs is not fail-closed. A healthy Redis answers
// in ~1ms, so this is a ceiling, never a normal-path cost.
const REDIS_OP_TIMEOUT_MS = toMs(1, 's');

// The fail-CLOSED sibling of `rateLimit` (ai spec §7.1). Same Redis fixed-window algorithm
// (INCR, PEXPIRE only on the first hit, `count > max` rejects) with three differences:
//
//   1. FAILS CLOSED — any Redis error is `503 RateLimiterUnavailable`, never a pass-through.
//      An endpoint that spends money at a provider must not become UNMETERED when Redis blinks.
//      The existing fail-open `rateLimit` is deliberately untouched: availability-over-enforcement
//      remains the right posture for public search, and this file adds a second posture rather
//      than changing the first.
//   2. `keyPrefix` — callers can own their key namespace (`ai:rpm:user:<id>`); default parity
//      with `rateLimit` (`ratelimit:<name>:…`).
//   3. Sets `Retry-After` (whole seconds remaining in the window, read from PTTL) on a 429.
//
// Buckets by the verified JWT subject (`keyBy: 'user'`) or the client IP (`keyBy: 'ip'`).
// NOTE: correct per-client IP bucketing requires `app.set('trust proxy', …)` to match the real
// number of trusted proxy hops — see src/app.ts.
export function rateLimitStrict(name: string, options: RateLimitStrictOptions) {
  const {windowMs, max, keyBy, keyPrefix} = options;
  const prefix = keyPrefix ?? `ratelimit:${name}`;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const key = `${prefix}:${bucketFor(req, keyBy)}`;

    let count: number;
    try {
      // ONE bounded, ATOMIC round trip. `PEXPIRE … NX` arms the TTL only when the key has none, so
      // the window is fixed (not sliding) exactly as before — but it can no longer be SKIPPED. The
      // previous `if (count === 1) pexpire(...)` left the key with NO TTL whenever the INCR
      // succeeded and the PEXPIRE then failed, and a key without a TTL only ever grows: once its
      // count passes `max` that caller is 429'd forever, until someone deletes the key by hand.
      // Inside MULTI both commands also survive a crash between them, and `NX` repairs any key that
      // was already orphaned. `windowMs` comes from pkg/utils/time `toMs` — no inline math.
      const results = await withTimeout(
        redis.multi().incr(key).pexpire(key, windowMs, 'NX').exec(),
        REDIS_OP_TIMEOUT_MS,
      );
      if (!results) throw new Error('MULTI aborted');
      for (const [commandErr] of results) {
        if (commandErr) throw commandErr;
      }
      count = Number(results[0][1]);
      if (!Number.isFinite(count)) throw new Error('non-numeric counter');
    } catch (err) {
      // FAIL CLOSED. Logged without any request content (CLAUDE.md §8).
      logger.error('strict rate-limit check failed (fail-closed)', {
        name,
        error: err instanceof Error ? err.message : String(err),
      });
      return next(new AppError('RateLimiterUnavailable', 503, 'Rate limiter unavailable'));
    }

    if (count > max) {
      res.setHeader('Retry-After', String(await retryAfterSeconds(key, windowMs)));
      return next(new AppError('TooManyRequests', 429, 'Too many requests'));
    }
    next();
  };
}

// Seconds remaining in the current window. A PTTL failure — including a HANG, hence the same 1s
// ceiling — is NOT escalated to a 503: the decision to reject is already made and correct, so we
// fall back to the full window length rather than converting a legitimate 429 into a service error.
async function retryAfterSeconds(key: string, windowMs: number): Promise<number> {
  try {
    const pttl = await withTimeout(redis.pttl(key), REDIS_OP_TIMEOUT_MS);
    if (pttl > 0) return Math.max(1, Math.ceil(pttl / 1000));
  } catch {
    // fall through to the window-length fallback
  }
  return Math.max(1, Math.ceil(windowMs / 1000));
}

// The per-caller bucket. `user` buckets by the verified subject, defensively falling back to IP if
// (unexpectedly) unauthenticated; `ip` always buckets by client IP.
function bucketFor(req: Request, keyBy: 'ip' | 'user'): string {
  if (keyBy === 'user' && req.user?.userId != null) {
    return `user:${req.user.userId}`;
  }
  return `ip:${ipOf(req)}`;
}

function ipOf(req: Request): string {
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
}
