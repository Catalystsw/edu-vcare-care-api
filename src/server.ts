import 'reflect-metadata';
// Register DI bindings (Logger, CacheProvider, IdentityClient, …) at boot.
// Imported after reflect-metadata so tsyringe decorator metadata is available.
import './lib/di/container';
import http from 'http';
import {createApp} from './app';
import {env} from './lib/config/env';
import {db} from './lib/knex/knex';
import {connectRedis, redis} from './lib/redis/redis';
import {logger} from './lib/logger/logger';

// Boot sequence:
//  1. reflect-metadata (above) for tsyringe decorators.
//  2. env is validated on import (lib/config/env).
//  3. register DI bindings.
//  4. connect datastores (fail fast if unreachable).
//  5. listen, with graceful shutdown on SIGTERM/SIGINT.
async function main(): Promise<void> {
  await db.raw('SELECT 1');
  await connectRedis();

  const app = createApp();
  const server = http.createServer(app);

  server.listen(env.port, () => {
    logger.info('Care service listening', {port: env.port, env: env.nodeEnv});
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down', {signal});
    server.close(async () => {
      try {
        await db.destroy();
        redis.disconnect();
      } finally {
        process.exit(0);
      }
    });
    // Hard-exit if graceful close hangs.
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error('Fatal boot error', {
    message: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  process.exit(1);
});
