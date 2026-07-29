import type {NextFunction, Request, Response} from 'express';
import {AppError} from '../error/AppError';
import {logger} from '../logger/logger';
import {redis} from '../redis/redis';
import type {RateLimitOptions} from './types';

// Redis-backed fixed-window rate limiter (CLAUDE.md §14, spec §6). Counts requests per
// (name, caller) bucket inside a fixed window; the (max+1)th request within the window is
// rejected with 429 TooManyRequests. Public reads are keyed by client IP, authenticated writes by
// the verified JWT subject (`req.user.userId`, resolved server-side — never client input).
//
// FAILS OPEN: on any Redis error the request is allowed through (availability over enforcement —
// CLAUDE.md §11) and the failure is logged. The limiter must never take down a public endpoint.
export function rateLimit(name: string, options: RateLimitOptions) {
  const {windowMs, max, keyBy} = options;

  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const key = `ratelimit:${name}:${bucketFor(req, keyBy)}`;
    try {
      const count = await redis.incr(key);
      // Set the window TTL only on the first hit so the window is fixed from first request, not
      // extended by later ones (no inline ms math — windowMs comes from pkg/utils/time `toMs`).
      if (count === 1) {
        await redis.pexpire(key, windowMs);
      }
      if (count > max) {
        return next(new AppError('TooManyRequests', 429));
      }
      next();
    } catch (err) {
      logger.warn('rate-limit check failed (fail-open)', {
        name,
        error: err instanceof Error ? err.message : String(err),
      });
      next();
    }
  };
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
