import type {Redis} from 'ioredis';
import type {ICacheProvider} from './cache.interface';

// Thin ICacheProvider over an injected ioredis client. Kept in `pkg` (no env,
// no singletons) — the concrete client is created in lib and passed in.
export class RedisCacheProvider implements ICacheProvider {
  constructor(private readonly client: Redis) {}

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (ttlSeconds && ttlSeconds > 0) {
      await this.client.set(key, value, 'EX', ttlSeconds);
    } else {
      await this.client.set(key, value);
    }
  }

  async del(key: string): Promise<number> {
    return this.client.del(key);
  }
}
