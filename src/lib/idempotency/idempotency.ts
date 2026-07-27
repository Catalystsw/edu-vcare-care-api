import type {NextFunction, Request, Response} from 'express';
import {container} from '../di/container';
import {TOKENS} from '../di/tokens';
import {AppError} from '../error/AppError';
import {toSeconds} from '../../pkg/utils/time';
import type {ICacheProvider} from '../../pkg/cache/cache.interface';
import type {IdempotencyOptions} from './types';

const TTL_SECONDS = toSeconds(1, 'd');

// Redis-backed idempotency for state-changing routes (CLAUDE.md §10).
// First request for a key is executed and its response cached (24h TTL);
// retries with the same Idempotency-Key return the cached response.
// `strict:true` requires the header (400 if missing) — used on booking/etc.
export function idempotency(options: IdempotencyOptions = {}) {
  const {strict = false} = options;

  return async (req: Request, _res: Response, next: NextFunction) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      return next();
    }

    const idempotencyKey = req.headers['idempotency-key'] as string | undefined;

    if (!idempotencyKey) {
      if (strict) return next(new AppError('IdempotencyKeyRequired', 400));
      return next();
    }

    try {
      const cache = container.resolve<ICacheProvider>(TOKENS.CacheProvider);
      const key = `idempotency:${req.method}:${req.originalUrl}:${idempotencyKey}`;

      const cached = await cache.get(key);
      if (cached) {
        _res.status(200).json(JSON.parse(cached));
        return;
      }

      // Capture the eventual response body and cache it on the way out.
      const originalJson = _res.json.bind(_res);
      _res.json = ((body: unknown) => {
        void cache.set(key, JSON.stringify(body), TTL_SECONDS);
        return originalJson(body);
      }) as Response['json'];

      next();
    } catch {
      // Redis unavailable: fail closed for strict routes, otherwise proceed.
      if (strict) return next(new AppError('IdempotencyUnavailable', 503));
      next();
    }
  };
}
