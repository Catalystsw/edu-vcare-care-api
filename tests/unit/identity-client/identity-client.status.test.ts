import {redisMock, resetRedis, makeLogger, jsonResponse, freshTokenJson, instantBackoff} from './support';

jest.mock('../../../src/lib/redis/redis', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {redisMock: r} = require('./support');
  return {redis: r, connectRedis: jest.fn(), pingRedis: jest.fn()};
});

import {IdentityClient} from '../../../src/lib/identity-client/identity-client';

describe('IdentityClient.setUserStatus — Case 1 & Case 3 (surface failure)', () => {
  beforeEach(() => {
    resetRedis();
    jest.restoreAllMocks();
    redisMock.get.mockResolvedValue(freshTokenJson()); // isolate from token exchange
  });

  it('success path resolves void and PATCHes status+reason with Bearer, correlation, no X-User-Id', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(200, {success: true, data: {}}));
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      new IdentityClient(makeLogger()).setUserStatus(42, 'active', {reason: 'approved', correlationId: 'cid-1'}),
    ).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://identity.test.internal/internal/users/42/status');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({status: 'active', reason: 'approved'});
    expect(init.headers.authorization).toBe('Bearer cached-service-token');
    expect(init.headers['x-correlation-id']).toBe('cid-1');
    const headerKeys = Object.keys(init.headers).map((k) => k.toLowerCase());
    expect(headerKeys).not.toContain('x-user-id');
  });

  it('Case 1 (active): throws IdentityStatusUpdateFailed after the retry budget is exhausted', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(500, {}));
    global.fetch = fetchMock as unknown as typeof fetch;
    instantBackoff(IdentityClient);
    const logger = makeLogger();

    await expect(new IdentityClient(logger).setUserStatus(7, 'active')).rejects.toMatchObject({
      code: 'IdentityStatusUpdateFailed',
      statusCode: 502,
    });
    // 2 retries → 3 attempts.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(logger.error).toHaveBeenCalled();
  });

  it('Case 1 (rejected): also surfaces IdentityStatusUpdateFailed on exhausted retries', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse(503, {})) as unknown as typeof fetch;
    instantBackoff(IdentityClient);

    await expect(new IdentityClient(makeLogger()).setUserStatus(7, 'rejected')).rejects.toMatchObject({
      code: 'IdentityStatusUpdateFailed',
    });
  });

  it('Case 3 (suspended): must-not-degrade — MORE retries, an alert-level log, then throws', async () => {
    const fetchMock = jest.fn().mockRejectedValue(new Error('ECONNRESET'));
    global.fetch = fetchMock as unknown as typeof fetch;
    instantBackoff(IdentityClient);
    const logger = makeLogger();

    const p = new IdentityClient(logger).setUserStatus(9, 'suspended', {reason: 'fraud'});

    await expect(p).rejects.toMatchObject({code: 'IdentitySuspensionFailed', statusCode: 502});
    // 4 retries → 5 attempts (strictly more than Case 1's 3).
    expect(fetchMock).toHaveBeenCalledTimes(5);
    // Alert is an error-level log mentioning the suspension.
    expect(logger.error).toHaveBeenCalled();
    const alerted = logger.error.mock.calls.some(([msg]) => String(msg).includes('ALERT'));
    expect(alerted).toBe(true);
  });

  it('Case 3 never resolves without a confirmed 2xx (rejects, does not silently succeed)', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse(500, {})) as unknown as typeof fetch;
    instantBackoff(IdentityClient);

    const settled = await new IdentityClient(makeLogger())
      .setUserStatus(9, 'suspended')
      .then(() => 'resolved')
      .catch(() => 'rejected');

    expect(settled).toBe('rejected');
  });

  it('does not retry a deterministic 4xx (e.g. 403) — single attempt, then surfaces', async () => {
    const fetchMock = jest.fn().mockResolvedValue(jsonResponse(403, {}));
    global.fetch = fetchMock as unknown as typeof fetch;
    instantBackoff(IdentityClient);

    await expect(new IdentityClient(makeLogger()).setUserStatus(7, 'active')).rejects.toMatchObject({
      code: 'IdentityStatusUpdateFailed',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
