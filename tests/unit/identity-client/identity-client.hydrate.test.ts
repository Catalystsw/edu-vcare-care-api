import {
  redisMock,
  resetRedis,
  makeLogger,
  jsonResponse,
  freshTokenJson,
  wireUser,
  instantBackoff,
} from './support';

jest.mock('../../../src/lib/redis/redis', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {redisMock: r} = require('./support');
  return {redis: r, connectRedis: jest.fn(), pingRedis: jest.fn()};
});

import {IdentityClient} from '../../../src/lib/identity-client/identity-client';

// Extract the `ids` query lengths from every GET /internal/users call.
function idsPerCall(fetchMock: jest.Mock): number[] {
  return fetchMock.mock.calls
    .map(([url]) => new URL(url as string))
    .filter((u) => u.pathname === '/internal/users')
    .map((u) => (u.searchParams.get('ids') ?? '').split(',').filter(Boolean).length);
}

describe('IdentityClient.hydrateUsers — Case 2 (degrade, never fail)', () => {
  beforeEach(() => {
    resetRedis();
    jest.restoreAllMocks();
    // A fresh shared token so hydrate drives only its own GET calls.
    redisMock.get.mockResolvedValue(freshTokenJson());
  });

  it('degrades to an empty map when Identity is unreachable — never throws', async () => {
    redisMock.mget.mockResolvedValue([null]);
    const fetchMock = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    global.fetch = fetchMock as unknown as typeof fetch;
    instantBackoff(IdentityClient);

    const map = await new IdentityClient(makeLogger()).hydrateUsers([1], 'cid-x');

    expect(map.size).toBe(0);
    // 2 retries → 3 attempts, all failing, then swallowed.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('degrades to a PARTIAL map: cache hits survive an outage on the misses', async () => {
    // id 1 is cached; id 2 misses and its fetch fails.
    redisMock.mget.mockResolvedValue([JSON.stringify(mappedUser(1)), null]);
    global.fetch = jest.fn().mockRejectedValue(new Error('timeout')) as unknown as typeof fetch;
    instantBackoff(IdentityClient);

    const map = await new IdentityClient(makeLogger()).hydrateUsers([1, 2]);

    expect(map.size).toBe(1);
    expect(map.get(1)).toBeDefined();
    expect(map.get(2)).toBeUndefined();
  });

  it('batches unique cache-miss ids at <=100: 250 ids → 3 GET calls (100, 100, 50)', async () => {
    redisMock.mget.mockImplementation((...keys: string[]) => Promise.resolve(keys.map(() => null)));
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, {success: true, data: []}));
    global.fetch = fetchMock as unknown as typeof fetch;

    const ids = Array.from({length: 250}, (_, i) => i + 1);
    await new IdentityClient(makeLogger()).hydrateUsers(ids);

    expect(idsPerCall(fetchMock)).toEqual([100, 100, 50]);
  });

  it('de-duplicates ids before batching (5,5,5 → a single 1-id call)', async () => {
    redisMock.mget.mockResolvedValue([null]);
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, {success: true, data: [wireUser(5)]}));
    global.fetch = fetchMock as unknown as typeof fetch;

    await new IdentityClient(makeLogger()).hydrateUsers([5, 5, 5]);

    expect(idsPerCall(fetchMock)).toEqual([1]);
  });

  it('serves an all-cache-hit request with ZERO HTTP calls', async () => {
    redisMock.mget.mockResolvedValue([JSON.stringify(mappedUser(1)), JSON.stringify(mappedUser(2))]);
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const map = await new IdentityClient(makeLogger()).hydrateUsers([1, 2]);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(map.size).toBe(2);
  });

  it('writes freshly-fetched users back to Redis with the 60s TTL', async () => {
    redisMock.mget.mockResolvedValue([JSON.stringify(mappedUser(1)), null]); // 1 hit, 2 miss
    global.fetch = jest
      .fn()
      .mockResolvedValue(jsonResponse(200, {success: true, data: [wireUser(2)]})) as unknown as typeof fetch;

    const map = await new IdentityClient(makeLogger()).hydrateUsers([1, 2]);

    expect(map.size).toBe(2);
    expect(redisMock.pipelineObj.set).toHaveBeenCalledWith(
      'identity:user:2',
      expect.any(String),
      'EX',
      60,
    );
  });

  it('treats a Redis cache-read error as a miss and still fetches (never fails the search)', async () => {
    redisMock.mget.mockRejectedValue(new Error('redis down'));
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, {success: true, data: [wireUser(1)]}));
    global.fetch = fetchMock as unknown as typeof fetch;

    const map = await new IdentityClient(makeLogger()).hydrateUsers([1]);

    expect(map.get(1)).toBeDefined();
    expect(idsPerCall(fetchMock)).toEqual([1]);
  });

  it('propagates x-correlation-id and a Bearer token, and sends no X-User-Id', async () => {
    redisMock.mget.mockResolvedValue([null]);
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, {success: true, data: [wireUser(1)]}));
    global.fetch = fetchMock as unknown as typeof fetch;

    await new IdentityClient(makeLogger()).hydrateUsers([1], 'corr-42');

    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers['x-correlation-id']).toBe('corr-42');
    expect(init.headers.authorization).toBe('Bearer cached-service-token');
    const headerKeys = Object.keys(init.headers).map((k) => k.toLowerCase());
    expect(headerKeys).not.toContain('x-user-id');
  });

  it('force-refreshes the token once on a 401 and retries the same GET', async () => {
    redisMock.mget.mockResolvedValue([null]);
    let usersCalls = 0;
    const fetchMock = jest.fn((url: string) => {
      if (url.includes('/internal/auth/token')) {
        return Promise.resolve(
          jsonResponse(200, {access_token: 'fresh-tok', token_type: 'Bearer', expires_in: 300, scope: 's'}),
        );
      }
      usersCalls += 1;
      return Promise.resolve(
        usersCalls === 1
          ? jsonResponse(401, {})
          : jsonResponse(200, {success: true, data: [wireUser(1)]}),
      );
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const map = await new IdentityClient(makeLogger()).hydrateUsers([1], 'cid');

    expect(map.get(1)).toBeDefined();
    // GET(401) + token exchange + GET(200) = 3 fetches.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const retriedGet = fetchMock.mock.calls.find(
      ([u], i) => (u as string).includes('/internal/users') && i === 2,
    );
    expect(retriedGet?.[1].headers.authorization).toBe('Bearer fresh-tok');
  });
});

// A user object shaped like the domain IdentityUser (what sits in identity:user:{id}).
function mappedUser(id: number): Record<string, unknown> {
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
