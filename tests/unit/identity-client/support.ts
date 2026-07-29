// Shared test doubles for the IdentityClient unit suite (CLAUDE.md §12 — mocks
// live only in unit tests). The redis module is mocked once per test file via
//   jest.mock('.../lib/redis/redis', () => { const {redisMock} = require('./support'); ... })
// so every file shares this in-memory fake; reset it in beforeEach.
import type {Logger} from '../../../src/lib/logger/logger';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const redisMock: any = {
  get: jest.fn(),
  set: jest.fn(),
  mget: jest.fn(),
  pipeline: jest.fn(),
  pipelineObj: null,
};

export function resetRedis(): void {
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue('OK');
  redisMock.mget.mockReset().mockResolvedValue([]);
  redisMock.pipelineObj = {
    set: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue([]),
  };
  redisMock.pipeline.mockReset().mockReturnValue(redisMock.pipelineObj);
}

// A logger whose calls we can inspect; also silences stdout during tests.
export interface SpyLogger extends Logger {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
  debug: jest.Mock;
  log: jest.Mock;
}

export function makeLogger(): SpyLogger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    log: jest.fn(),
  } as unknown as SpyLogger;
}

// Flatten every metadata object passed to the logger, for secret-leak assertions.
export function allLogArgs(logger: SpyLogger): string {
  const calls = [
    ...logger.info.mock.calls,
    ...logger.warn.mock.calls,
    ...logger.error.mock.calls,
    ...logger.debug.mock.calls,
    ...logger.log.mock.calls,
  ];
  return JSON.stringify(calls);
}

// A minimal fetch Response stand-in.
export function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

// A fresh service token as it sits in the shared Redis cache (isolates callers
// from the token-exchange round-trip so they only drive their own fetches).
export function freshTokenJson(accessToken = 'cached-service-token'): string {
  return JSON.stringify({
    accessToken,
    expiresAtSec: Math.floor(Date.now() / 1000) + 3600,
    scope: 'internal.users:read internal.users:write',
  });
}

// A wire User as Identity returns it (camelCase subset).
export function wireUser(id: number): Record<string, unknown> {
  return {
    id,
    publicId: `pub-${id}`,
    email: `user${id}@example.com`,
    fullName: `User ${id}`,
    avatarUrl: null,
    role: 'doctor',
    status: 'active',
    timezone: 'UTC',
    locale: 'en',
  };
}

// Silence the private backoff so retry budgets are exercised without real delay.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function instantBackoff(ClientCtor: any): jest.SpyInstance {
  return jest.spyOn(ClientCtor.prototype, 'backoff').mockResolvedValue(undefined);
}
