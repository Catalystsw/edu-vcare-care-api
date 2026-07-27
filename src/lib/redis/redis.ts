import Redis from 'ioredis';
import {env} from '../config/env';
import {logger} from '../logger/logger';

// Single shared ioredis client, built from REDIS_URL. `lazyConnect` so the
// connection is established explicitly at boot (server.ts) and failures are
// visible rather than swallowed.
export const redis = new Redis(env.redisUrl, {
  lazyConnect: true,
  maxRetriesPerRequest: 3,
});

redis.on('error', (err) => {
  logger.error('Redis error', {message: err.message});
});

export async function connectRedis(): Promise<void> {
  if (redis.status === 'ready' || redis.status === 'connecting') return;
  await redis.connect();
}

export async function pingRedis(): Promise<void> {
  const pong = await redis.ping();
  if (pong !== 'PONG') {
    throw new Error(`Unexpected Redis PING response: ${pong}`);
  }
}
