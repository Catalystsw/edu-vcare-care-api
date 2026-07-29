import {redisMock, resetRedis, makeLogger, allLogArgs, jsonResponse, freshTokenJson, wireUser} from './support';

// Mock the shared redis module with our inspectable fake (the only place mocks
// live — CLAUDE.md §12).
jest.mock('../../../src/lib/redis/redis', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {redisMock: r} = require('./support');
  return {redis: r, connectRedis: jest.fn(), pingRedis: jest.fn()};
});

import {IdentityClient} from '../../../src/lib/identity-client/identity-client';

function tokenResponse(accessToken: string, expiresIn = 300): Response {
  return jsonResponse(200, {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: expiresIn,
    scope: 'internal.users:read internal.users:write',
  });
}

describe('IdentityClient — service-token acquisition', () => {
  beforeEach(() => {
    resetRedis();
    jest.restoreAllMocks();
  });
  afterEach(() => jest.useRealTimers());

  it('exchanges once, reuses the in-memory token, and re-exchanges proactively before expiry', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-28T00:00:00Z'));
    // No shared token in Redis → first call must exchange.
    redisMock.get.mockResolvedValue(null);
    const fetchMock = jest.fn().mockResolvedValue(tokenResponse('tok-1', 300));
    global.fetch = fetchMock as unknown as typeof fetch;

    const client = new IdentityClient(makeLogger());

    await client.ping();
    await client.ping(); // in-memory token still fresh → no second exchange
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Advance to within REFRESH_SKEW_SEC (30s) of the 300s expiry.
    jest.setSystemTime(new Date('2026-07-28T00:04:40Z')); // +280s
    fetchMock.mockResolvedValue(tokenResponse('tok-2', 300));
    await client.ping();
    expect(fetchMock).toHaveBeenCalledTimes(2); // re-minted BEFORE it expired
  });

  it('reuses a fresh token from the shared Redis cache without any network exchange', async () => {
    redisMock.get.mockResolvedValue(freshTokenJson('shared-tok'));
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const ok = await new IdentityClient(makeLogger()).ping();

    expect(ok).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('caches a freshly-minted token in Redis under identity:service-token', async () => {
    redisMock.get.mockResolvedValue(null);
    global.fetch = jest.fn().mockResolvedValue(tokenResponse('tok-1', 300)) as unknown as typeof fetch;

    await new IdentityClient(makeLogger()).ping();

    expect(redisMock.set).toHaveBeenCalledWith(
      'identity:service-token',
      expect.any(String),
      'EX',
      270, // 300 - REFRESH_SKEW_SEC(30)
    );
  });

  it('posts client-credentials to /internal/auth/token and sends no X-User-Id', async () => {
    redisMock.get.mockResolvedValue(null);
    const fetchMock = jest.fn().mockResolvedValue(tokenResponse('tok-1', 300));
    global.fetch = fetchMock as unknown as typeof fetch;

    await new IdentityClient(makeLogger()).ping();

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://identity.test.internal/internal/auth/token');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      grant_type: 'client_credentials',
      client_id: 'care-service-test',
      client_secret: 'test-service-secret',
    });
    const headerKeys = Object.keys(init.headers).map((k) => k.toLowerCase());
    expect(headerKeys).not.toContain('x-user-id');
  });

  it('ping resolves false (never throws) when the exchange endpoint is unreachable', async () => {
    redisMock.get.mockResolvedValue(null);
    global.fetch = jest.fn().mockResolvedValue(jsonResponse(401, {})) as unknown as typeof fetch;

    await expect(new IdentityClient(makeLogger()).ping()).resolves.toBe(false);
  });

  it('never logs the client secret or the minted service token', async () => {
    redisMock.get.mockResolvedValue(null);
    // Exchange succeeds (mints a token), then a status update fails and logs an error.
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(tokenResponse('super-secret-token-xyz', 300))
      .mockResolvedValue(jsonResponse(500, {}));
    const logger = makeLogger();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    jest.spyOn(IdentityClient.prototype as any, 'backoff').mockResolvedValue(undefined);
    const client = new IdentityClient(logger);

    await client.hydrateUsers([1]).catch(() => undefined);
    await client.setUserStatus(7, 'active').catch(() => undefined);

    const logged = allLogArgs(logger);
    expect(logged).not.toContain('test-service-secret');
    expect(logged).not.toContain('super-secret-token-xyz');
  });

  it('hydrateUsers returns wire users mapped to the domain shape', async () => {
    redisMock.get.mockResolvedValue(freshTokenJson());
    redisMock.mget.mockResolvedValue([null]);
    global.fetch = jest
      .fn()
      .mockResolvedValue(jsonResponse(200, {success: true, data: [wireUser(1)]})) as unknown as typeof fetch;

    const map = await new IdentityClient(makeLogger()).hydrateUsers([1]);

    expect(map.get(1)).toMatchObject({id: 1, publicId: 'pub-1', fullName: 'User 1', role: 'doctor'});
  });
});
