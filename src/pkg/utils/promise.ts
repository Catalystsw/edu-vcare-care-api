// Framework-free promise helpers (CLAUDE.md §3: `pkg` imports nothing from lib/app/env).

// A bounded wait. Rejects with `PromiseTimeoutError` if `promise` has not settled within `ms`.
//
// WHY THIS EXISTS: `ioredis` queues commands while a connection is down and retries the CONNECTION,
// so an unreachable Redis does not fail fast — an `await redis.get(...)` can sit for tens of seconds
// before its error surfaces. On a path that spends money at an external provider that is
// unacceptable in both directions: a "best-effort" cache read must not add 30s of latency, and a
// FAIL-CLOSED spend check must fail closed PROMPTLY rather than hanging the request.
//
// The underlying promise is NOT cancelled (there is nothing to cancel a queued Redis command with);
// we simply stop waiting for it, and swallow its eventual rejection so it cannot surface as an
// unhandled rejection later.
export class PromiseTimeoutError extends Error {
  constructor(ms: number) {
    super(`Operation timed out after ${ms}ms`);
    this.name = 'PromiseTimeoutError';
  }
}

export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new PromiseTimeoutError(ms)), ms);
  });
  // Detach a no-op handler so an abandoned rejection never becomes an unhandled one.
  promise.catch(() => undefined);
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
