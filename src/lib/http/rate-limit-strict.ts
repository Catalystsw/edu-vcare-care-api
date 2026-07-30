import type {NextFunction, Request, Response} from 'express';
import {AppError} from '../error/AppError';
import {logger} from '../logger/logger';
import {redis} from '../redis/redis';
import type {RateLimitStrictOptions} from './types';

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
      count = await redis.incr(key);
      // Fixed (not sliding) window: arm the TTL only on the first hit so later requests inside
      // the window never extend it. `windowMs` comes from pkg/utils/time `toMs` — no inline math.
      if (count === 1) {
        await redis.pexpire(key, windowMs);
      }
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

// Seconds remaining in the current window. A PTTL failure is NOT escalated to a 503: the decision
// to reject is already made and correct, so we fall back to the full window length rather than
// converting a legitimate 429 into a service error.
async function retryAfterSeconds(key: string, windowMs: number): Promise<number> {
  try {
    const pttl = await redis.pttl(key);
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
