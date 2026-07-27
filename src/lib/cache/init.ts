import {RedisCacheProvider} from '../../pkg/cache/redis';
import {redis} from '../redis/redis';

// App-aware wiring: wrap the shared ioredis client in the framework-free
// RedisCacheProvider. Registered against TOKENS.CacheProvider in container.ts.
export const cacheProvider = new RedisCacheProvider(redis);
