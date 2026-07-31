import {apiError, okResponse, openaiMock, redisMock, resetOpenAi, resetRedis} from './support';

// Unit: the circuit breaker (ai spec §4.4) — the in-process state machine plus its Redis mirror.
// Both the SDK and Redis are mocked here (the only place mocks live). What matters:
//   • it trips on AVAILABILITY failures only — a refusal/incomplete/unusable output means the
//     provider is HEALTHY, and tripping on those would take the feature down over a prompt problem;
//   • `isOpen()` is a read-only pre-check that consumes NO half-open probe slot, so the service can
//     short-circuit BEFORE reserving tokens (rule 5);
//   • a Redis outage degrades to the in-process breaker and must never HANG the request.
jest.mock('openai', () => {
   
  const {openaiMock: mock} = require('./support');
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({responses: {create: mock.create}})),
  };
});
jest.mock('../../../../src/lib/redis/redis', () => {
   
  const {redisMock: r} = require('./support');
  return {redis: r, connectRedis: jest.fn(), pingRedis: jest.fn()};
});

import {
  BREAKER_COOLDOWN_MS,
  BREAKER_THRESHOLD,
  LlmBreaker,
} from '../../../../src/lib/llm-client/breaker';
import {LlmClient} from '../../../../src/lib/llm-client/llm-client';
import {isLlmError} from '../../../../src/lib/llm-client/errors';
import {makeLogger, refusalResponse, incompleteResponse} from './support';

const request = {
  instructions: 'SYSTEM',
  input: 'chest tightness for two days',
  schemaName: 'complaint_parse',
  schema: {type: 'object'} as Readonly<Record<string, unknown>>,
  maxOutputTokens: 600,
  userHash: 'hash',
  correlationId: 'cid-1',
};

let client: LlmClient;

beforeEach(() => {
  resetOpenAi();
  resetRedis();
  jest.useRealTimers();
  client = new LlmClient(makeLogger());
  jest
    .spyOn(LlmClient.prototype as unknown as {sleep: () => Promise<void>}, 'sleep')
    .mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('LlmBreaker — tripping (ai spec §4.4)', () => {
  it('should open after exactly BREAKER_THRESHOLD consecutive availability failures', async () => {
    const breaker = new LlmBreaker();
    for (let i = 0; i < BREAKER_THRESHOLD - 1; i += 1) {
      await breaker.onAvailabilityFailure();
    }
    expect(breaker.snapshot().state).toBe('closed');
    expect(await breaker.isOpen()).toBe(false);

    await breaker.onAvailabilityFailure();

    expect(breaker.snapshot()).toMatchObject({
      state: 'open',
      consecutiveFailures: BREAKER_THRESHOLD,
      cooldownMs: BREAKER_COOLDOWN_MS,
    });
    expect(await breaker.isOpen()).toBe(true);
    expect(await breaker.allow()).toBe(false);
  });

  it('should reset the CONSECUTIVE counter on any success', async () => {
    const breaker = new LlmBreaker();
    await breaker.onAvailabilityFailure();
    await breaker.onAvailabilityFailure();
    await breaker.onSuccess();
    for (let i = 0; i < BREAKER_THRESHOLD - 1; i += 1) {
      await breaker.onAvailabilityFailure();
    }
    expect(breaker.snapshot().state).toBe('closed');
  });

  it('should let exactly ONE half-open probe through once the cooldown elapses', async () => {
    const breaker = new LlmBreaker();
    for (let i = 0; i < BREAKER_THRESHOLD; i += 1) await breaker.onAvailabilityFailure();
    expect(await breaker.allow()).toBe(false);

    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + BREAKER_COOLDOWN_MS + 1);

    expect(await breaker.allow()).toBe(true); // the probe
    expect(breaker.snapshot().state).toBe('half_open');
    expect(await breaker.allow()).toBe(false); // no thundering herd against a recovering provider
  });

  it('should re-open with a DOUBLED cooldown when the half-open probe fails', async () => {
    const breaker = new LlmBreaker();
    for (let i = 0; i < BREAKER_THRESHOLD; i += 1) await breaker.onAvailabilityFailure();
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + BREAKER_COOLDOWN_MS + 1);
    await breaker.allow();

    await breaker.onAvailabilityFailure();

    expect(breaker.snapshot()).toMatchObject({
      state: 'open',
      cooldownMs: BREAKER_COOLDOWN_MS * 2,
    });
  });

  it('should close and reset the cooldown when the half-open probe succeeds', async () => {
    const breaker = new LlmBreaker();
    for (let i = 0; i < BREAKER_THRESHOLD; i += 1) await breaker.onAvailabilityFailure();
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + BREAKER_COOLDOWN_MS + 1);
    await breaker.allow();

    await breaker.onSuccess();

    expect(breaker.snapshot()).toMatchObject({
      state: 'closed',
      consecutiveFailures: 0,
      cooldownMs: BREAKER_COOLDOWN_MS,
      openUntilMs: null,
    });
    expect(redisMock.del).toHaveBeenCalledWith('ai:breaker:state');
  });

  it('should release the probe slot after a DETERMINISTIC 4xx (onNeutral, as-built #8)', async () => {
    const breaker = new LlmBreaker();
    for (let i = 0; i < BREAKER_THRESHOLD; i += 1) await breaker.onAvailabilityFailure();
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + BREAKER_COOLDOWN_MS + 1);
    await breaker.allow();
    const failuresBefore = breaker.snapshot().consecutiveFailures;

    breaker.onNeutral();

    // A config error says nothing about availability: the counter is untouched, and the breaker does
    // not wedge half-open waiting for a probe that already came back.
    expect(breaker.snapshot().consecutiveFailures).toBe(failuresBefore);
    expect(await breaker.allow()).toBe(true);
  });
});

describe('LlmBreaker — the Redis mirror (cross-instance view)', () => {
  it('should write the mirror with a TTL equal to the cooldown when it opens', async () => {
    const breaker = new LlmBreaker();
    for (let i = 0; i < BREAKER_THRESHOLD; i += 1) await breaker.onAvailabilityFailure();

    expect(redisMock.set).toHaveBeenCalledWith(
      'ai:breaker:state',
      expect.any(String),
      'PX',
      BREAKER_COOLDOWN_MS,
    );
    const [, payload] = redisMock.set.mock.calls[0] as [string, string];
    expect(JSON.parse(payload)).toMatchObject({cooldownMs: BREAKER_COOLDOWN_MS});
    // Counters only — no request content of any kind.
    expect(payload).not.toContain('chest');
  });

  it('should ADOPT a peer instance’s open state from the mirror', async () => {
    redisMock.get.mockResolvedValue(
      JSON.stringify({openUntilMs: Date.now() + 10_000, cooldownMs: BREAKER_COOLDOWN_MS}),
    );
    const breaker = new LlmBreaker();

    expect(await breaker.isOpen()).toBe(true);
    expect(breaker.snapshot().state).toBe('open');
  });

  it('should ignore an EXPIRED mirror entry', async () => {
    redisMock.get.mockResolvedValue(
      JSON.stringify({openUntilMs: Date.now() - 1, cooldownMs: BREAKER_COOLDOWN_MS}),
    );
    expect(await new LlmBreaker().isOpen()).toBe(false);
  });

  it('should ignore a corrupt mirror entry and stay closed (in-process state is authoritative)', async () => {
    redisMock.get.mockResolvedValue('{not json');
    expect(await new LlmBreaker().isOpen()).toBe(false);
  });

  it('should degrade to the in-process breaker when Redis errors, never failing a request itself', async () => {
    redisMock.get.mockRejectedValue(new Error('redis down'));
    redisMock.set.mockRejectedValue(new Error('redis down'));
    const breaker = new LlmBreaker();

    expect(await breaker.isOpen()).toBe(false);
    for (let i = 0; i < BREAKER_THRESHOLD; i += 1) await breaker.onAvailabilityFailure();
    expect(breaker.snapshot().state).toBe('open');
    expect(await breaker.allow()).toBe(false);
  });

  it('should BOUND a hanging mirror read at 1s — a Redis outage cannot add 40s per request', async () => {
    jest.useFakeTimers();
    // ioredis queues commands while the connection retries: the promise simply never settles.
    redisMock.get.mockReturnValue(new Promise(() => undefined));
    const breaker = new LlmBreaker();

    const pending = breaker.isOpen();
    await jest.advanceTimersByTimeAsync(1_000);
    await expect(pending).resolves.toBe(false);
  });
});

describe('LlmClient + breaker — what counts as an availability failure (case 12)', () => {
  it('should reject with LlmBreakerOpen and make NO provider call once the breaker is open', async () => {
    openaiMock.create.mockRejectedValue(apiError({status: 503, name: 'InternalServerError'}));
    // 5 consecutive availability failures — each attempt is retried once, so 2 calls per invocation.
    for (let i = 0; i < BREAKER_THRESHOLD; i += 1) {
      await client.createJson(request).catch(() => undefined);
    }
    const callsBefore = openaiMock.create.mock.calls.length;

    const err = (await client.createJson(request).catch((e: unknown) => e)) as {code: string};

    expect(isLlmError(err)).toBe(true);
    expect(err.code).toBe('LlmBreakerOpen');
    expect(openaiMock.create).toHaveBeenCalledTimes(callsBefore);
    expect(await client.isBreakerOpen()).toBe(true);
  });

  it.each([
    ['a refusal', () => refusalResponse()],
    ['a truncated response', () => incompleteResponse('max_output_tokens')],
    ['unusable output', () => okResponse('', {output: [], output_text: ''})],
  ])('should NOT trip the breaker on %s — the provider is healthy', async (_label, make) => {
    openaiMock.create.mockResolvedValue(make());

    for (let i = 0; i < BREAKER_THRESHOLD + 2; i += 1) {
      await client.createJson(request).catch(() => undefined);
    }

    expect(client.breakerState().state).toBe('closed');
    expect(client.breakerState().consecutiveFailures).toBe(0);
    expect(await client.isBreakerOpen()).toBe(false);
  });

  it('should NOT trip the breaker on a deterministic 4xx (only ops can fix it; retrying is pointless)', async () => {
    openaiMock.create.mockRejectedValue(apiError({status: 401, name: 'AuthenticationError'}));

    for (let i = 0; i < BREAKER_THRESHOLD + 2; i += 1) {
      await client.createJson(request).catch(() => undefined);
    }

    expect(client.breakerState().state).toBe('closed');
    expect(client.breakerState().consecutiveFailures).toBe(0);
  });

  it('should expose a read-only snapshot for the runbook (never wired into /api/health)', () => {
    expect(client.breakerState()).toEqual({
      state: 'closed',
      consecutiveFailures: 0,
      cooldownMs: BREAKER_COOLDOWN_MS,
      openUntilMs: null,
    });
  });
});
