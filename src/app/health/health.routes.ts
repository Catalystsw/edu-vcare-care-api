import {Router} from 'express';
import {pingDB} from '../../lib/knex/knex';
import {pingRedis} from '../../lib/redis/redis';

export const healthRouter = Router();

// GET /api/health — liveness+readiness. Verifies Postgres and Redis.
// 200 { status: 'ok' } when both pass; 503 { status: 'degraded', dependencies }
// when any hard dependency fails (CLAUDE.md §8).
healthRouter.get('/', async (_req, res) => {
  const dependencies: Record<string, 'ok' | 'down'> = {
    postgres: 'ok',
    redis: 'ok',
  };

  const checks = await Promise.allSettled([pingDB(), pingRedis()]);
  if (checks[0].status === 'rejected') dependencies.postgres = 'down';
  if (checks[1].status === 'rejected') dependencies.redis = 'down';

  const healthy = dependencies.postgres === 'ok' && dependencies.redis === 'ok';

  if (healthy) {
    res.status(200).json({status: 'ok'});
    return;
  }
  res.status(503).json({status: 'degraded', dependencies});
});
