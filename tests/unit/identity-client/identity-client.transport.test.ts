import {redisMock, resetRedis, makeLogger, freshTokenJson, instantBackoff} from './support';

jest.mock('../../../src/lib/redis/redis', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {redisMock: r} = require('./support');
  return {redis: r, connectRedis: jest.fn(), pingRedis: jest.fn()};
});

import {IdentityClient} from '../../../src/lib/identity-client/identity-client';

describe('IdentityClient — transport timeout (AbortController, 2s)', () => {
  beforeEach(() => {
    resetRedis();
    jest.restoreAllMocks();
    redisMock.get.mockResolvedValue(freshTokenJson()); // no token round-trip
    redisMock.mget.mockResolvedValue([null]);
  });
  afterEach(() => jest.useRealTimers());

  it('aborts a request that exceeds TIMEOUT_MS and treats the abort as a transient failure', async () => {
    jest.useFakeTimers();
    // A fetch that never resolves on its own — it settles only when the abort
    // signal fires (i.e. when the 2s timer trips).
    const fetchMock = jest.fn((_url: string, init: RequestInit) => {
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('AbortError')));
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    instantBackoff(IdentityClient); // retries proceed without real delay

    // Case 2 degrades, so this resolves to an empty map rather than throwing.
    const promise = new IdentityClient(makeLogger()).hydrateUsers([1], 'cid');

    // Trip the 2s timeout once per attempt (2 retries → 3 attempts).
    for (let i = 0; i < 3; i += 1) {
      await jest.advanceTimersByTimeAsync(2000);
    }

    const map = await promise;
    expect(map.size).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // Every attempt's signal was actually aborted by the timeout.
    expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit).signal?.aborted)).toBe(true);
  });
});
