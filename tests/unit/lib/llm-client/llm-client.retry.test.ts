import {apiError, okResponse, openaiMock, resetOpenAi, resetRedis} from './support';

// Unit: the retry / rate-limit / classification policy (cases 27, 28) and the sanitizer's promise
// held across EVERY failure path (case 25). The SDK is mocked; no HTTP, no spend.
//
// The policy the assertions pin (ai spec §4.4 + as-built #9):
//   • one bounded retry, only for a FAST availability failure;
//   • a full TIMEOUT is never retried — it already spent the per-attempt deadline;
//   • a deterministic 4xx is never retried and is logged at ERROR level for ops;
//   • a `retry-after` within the 2s cap is honored ONCE; above the cap we fail immediately rather
//     than parking a request behind a multi-minute provider cooldown.
jest.mock('openai', () => {
   
  const {openaiMock: mock} = require('./support');
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({responses: {create: mock.create}})),
  };
});
jest.mock('../../../../src/lib/redis/redis', () => {
   
  const {redisMock} = require('./support');
  return {redis: redisMock, connectRedis: jest.fn(), pingRedis: jest.fn()};
});

import {LlmClient, RETRY_AFTER_CAP_MS} from '../../../../src/lib/llm-client/llm-client';
import {isLlmError} from '../../../../src/lib/llm-client/errors';
import {allLogArgs, makeLogger, type SpyLogger} from './support';

const COMPLAINT = 'chest tightness and zzsecretmarkerzz for two days';
const API_KEY = 'sk-live-do-not-log-me';

const request = {
  instructions: 'SYSTEM: structure patient intake text',
  input: `<<<PATIENT_COMPLAINT_BEGIN>>>\n${COMPLAINT}\n<<<PATIENT_COMPLAINT_END>>>`,
  schemaName: 'complaint_parse',
  schema: {type: 'object'} as Readonly<Record<string, unknown>>,
  maxOutputTokens: 600,
  userHash: 'hash',
  correlationId: 'cid-1',
};

// An SDK error whose message embeds the serialized request body (the complaint) and the credential —
// the realistic worst case the sanitizer must contain.
const leaky = (status: number, extra: Record<string, string> = {}, name = 'APIError') =>
  apiError({
    status,
    name,
    message: `${status} error: {"input":"${COMPLAINT}","authorization":"Bearer ${API_KEY}"}`,
    headers: extra,
    code: 'some_code',
    requestID: 'req_1',
  });

let logger: SpyLogger;
let client: LlmClient;
let sleepSpy: jest.SpyInstance;

beforeEach(() => {
  resetOpenAi();
  resetRedis();
  logger = makeLogger();
  client = new LlmClient(logger);
  // The wait is INSPECTED, not performed: the policy is "how long would we wait", and a unit test
  // must not burn 250ms of wall clock to prove it.
  sleepSpy = jest
    .spyOn(LlmClient.prototype as unknown as {sleep: (ms: number) => Promise<void>}, 'sleep')
    .mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function failWith(err: unknown): Promise<{code: string}> {
  const thrown = await client.createJson(request).catch((e: unknown) => e);
  expect(isLlmError(thrown)).toBe(true);
  void err;
  return thrown as {code: string};
}

describe('LlmClient — retry policy (case 27)', () => {
  it('should retry ONCE after a 5xx and succeed on the second attempt (exactly 2 calls)', async () => {
    openaiMock.create
      .mockRejectedValueOnce(leaky(503))
      .mockResolvedValueOnce(okResponse());

    const outcome = await client.createJson(request);

    expect(outcome.kind).toBe('ok');
    expect(openaiMock.create).toHaveBeenCalledTimes(2);
    expect(sleepSpy).toHaveBeenCalledTimes(1);
    // 250ms + jitter(0..150ms) — bounded, jittered, never inline elsewhere.
    const [delay] = sleepSpy.mock.calls[0] as [number];
    expect(delay).toBeGreaterThanOrEqual(250);
    expect(delay).toBeLessThan(400);
  });

  it('should give up after the single retry when the 5xx persists (2 calls, then 503)', async () => {
    openaiMock.create.mockRejectedValue(leaky(502));

    const err = await failWith(null);

    expect(err.code).toBe('LlmUnavailable');
    expect(openaiMock.create).toHaveBeenCalledTimes(2);
  });

  it('should retry a transport error (no status) once', async () => {
    openaiMock.create
      .mockRejectedValueOnce(apiError({name: 'APIConnectionError', message: 'socket hang up'}))
      .mockResolvedValueOnce(okResponse());

    await expect(client.createJson(request)).resolves.toMatchObject({kind: 'ok'});
    expect(openaiMock.create).toHaveBeenCalledTimes(2);
  });

  it('should NOT retry a full timeout — exactly 1 call (the per-attempt deadline is already spent)', async () => {
    openaiMock.create.mockRejectedValue(
      apiError({name: 'APIConnectionTimeoutError', message: 'Request timed out'}),
    );

    const err = await failWith(null);

    expect(err.code).toBe('LlmUnavailable');
    expect(openaiMock.create).toHaveBeenCalledTimes(1);
    expect(sleepSpy).not.toHaveBeenCalled();
  });

  it('should NOT retry an AbortError-shaped timeout either', async () => {
    const abort = Object.assign(new Error('aborted'), {name: 'AbortError'});
    openaiMock.create.mockRejectedValue(abort);
    await failWith(null);
    expect(openaiMock.create).toHaveBeenCalledTimes(1);
  });

  it.each([400, 401, 403, 404])(
    'should NEVER retry a deterministic %s and should log at ERROR level for ops',
    async (status) => {
      openaiMock.create.mockRejectedValue(leaky(status));

      const err = await failWith(null);

      expect(err.code).toBe('LlmMisconfigured');
      expect(openaiMock.create).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        'LLM provider rejected the request (configuration/schema)',
        expect.objectContaining({provider: 'openai', providerStatus: status}),
      );
    },
  );
});

// A retried attempt is NOT a free attempt. The provider bills a `status:'failed'` response, so the
// usage the client reports must be the SUM across attempts — otherwise the spend guard reconciles on
// the last attempt only and `ai:tok:*` drifts permanently LOW, i.e. real spend exceeds what the
// budget guard believes (spec rule 6 / ADR 0012, the unsafe direction).
describe('LlmClient — usage is ACCUMULATED across attempts, never overwritten', () => {
  const usageOf = (total: number, input = total - 100, output = 100) => ({
    usage: {input_tokens: input, output_tokens: output, total_tokens: total},
  });

  it('should report attempt-1 + attempt-2 tokens when a usage-bearing `failed` retry then succeeds', async () => {
    openaiMock.create
      .mockResolvedValueOnce(okResponse(undefined, {status: 'failed', ...usageOf(400)}))
      .mockResolvedValueOnce(okResponse(undefined, usageOf(500)));

    const outcome = await client.createJson(request);

    expect(openaiMock.create).toHaveBeenCalledTimes(2);
    expect(outcome.kind).toBe('ok');
    expect(outcome.usage.totalTokens).toBe(400 + 500);
    expect(outcome.usage.inputTokens).toBe(300 + 400);
    expect(outcome.usage.outputTokens).toBe(100 + 100);
  });

  it('should carry the ACCUMULATED total on the error when both attempts fail', async () => {
    openaiMock.create
      .mockResolvedValueOnce(okResponse(undefined, {status: 'failed', ...usageOf(400)}))
      .mockResolvedValueOnce(okResponse(undefined, {status: 'failed', ...usageOf(500)}));

    const err = (await client.createJson(request).catch((e: unknown) => e)) as {
      code: string;
      usage?: {totalTokens: number};
    };

    expect(err.code).toBe('LlmUnavailable');
    expect(err.usage?.totalTokens).toBe(900);
  });

  it('should keep attempt-1 spend when the RETRY throws instead of answering', async () => {
    // The same leak by another route: the first attempt reported tokens, the second threw, and the
    // thrown error used to carry no usage at all — so the whole reservation was refunded.
    openaiMock.create
      .mockResolvedValueOnce(okResponse(undefined, {status: 'failed', ...usageOf(400)}))
      .mockRejectedValueOnce(leaky(503));

    const err = (await client.createJson(request).catch((e: unknown) => e)) as {
      code: string;
      usage?: {totalTokens: number};
      message: string;
    };

    expect(err.code).toBe('LlmUnavailable');
    expect(err.usage?.totalTokens).toBe(400);
    // Still a FIXED message — attaching usage must never re-introduce provider text (ADR 0011).
    expect(err.message).toBe('LLM provider unavailable');
    expect(err.message).not.toContain('zzsecretmarkerzz');
  });

  it('should report a single attempt verbatim when there is no retry (no double counting)', async () => {
    openaiMock.create.mockResolvedValueOnce(okResponse(undefined, usageOf(500)));

    const outcome = await client.createJson(request);

    expect(openaiMock.create).toHaveBeenCalledTimes(1);
    expect(outcome.usage.totalTokens).toBe(500);
  });
});

describe('LlmClient — 429 handling (case 28)', () => {
  it('should honor a retry-after WITHIN the cap once, then succeed', async () => {
    openaiMock.create
      .mockRejectedValueOnce(leaky(429, {'retry-after': '1'}))
      .mockResolvedValueOnce(okResponse());

    const outcome = await client.createJson(request);

    expect(outcome.kind).toBe('ok');
    expect(openaiMock.create).toHaveBeenCalledTimes(2);
    // The provider-instructed wait is used verbatim (and extends the budget rather than consuming it).
    expect(sleepSpy).toHaveBeenCalledWith(1000, 'cid-1');
  });

  it('should prefer retry-after-ms when the provider sends both', async () => {
    openaiMock.create
      .mockRejectedValueOnce(leaky(429, {'retry-after-ms': '400', 'retry-after': '5'}))
      .mockResolvedValueOnce(okResponse());

    await client.createJson(request);
    expect(sleepSpy).toHaveBeenCalledWith(400, 'cid-1');
  });

  it('should fail IMMEDIATELY with no wait when retry-after exceeds the 2s cap', async () => {
    openaiMock.create.mockRejectedValue(leaky(429, {'retry-after': '60'}));

    const err = await failWith(null);

    expect(err.code).toBe('LlmRateLimited');
    expect(openaiMock.create).toHaveBeenCalledTimes(1);
    expect(sleepSpy).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      'LLM rate limited with a retry-after above the cap',
      expect.objectContaining({retryAfterMs: 60_000, retryAfterCapMs: RETRY_AFTER_CAP_MS}),
    );
  });

  it('should surface retryAfterMs on the error so a caller can log it', async () => {
    openaiMock.create.mockRejectedValue(leaky(429, {'retry-after': '60'}));
    const err = (await client.createJson(request).catch((e: unknown) => e)) as {
      retryAfterMs?: number;
    };
    expect(err.retryAfterMs).toBe(60_000);
  });

  it('should retry a 429 with NO retry-after header using its own jittered backoff', async () => {
    openaiMock.create.mockRejectedValueOnce(leaky(429)).mockResolvedValueOnce(okResponse());

    await expect(client.createJson(request)).resolves.toMatchObject({kind: 'ok'});
    const [delay] = sleepSpy.mock.calls[0] as [number];
    expect(delay).toBeGreaterThanOrEqual(250);
  });
});

describe('LlmClient — the sanitizer holds on EVERY failure path (case 25)', () => {
  const paths: Array<[string, () => unknown]> = [
    ['a 5xx after the retry budget', () => leaky(500)],
    ['a deterministic 400 (invalid schema)', () => leaky(400)],
    ['a 401 (bad key)', () => leaky(401)],
    ['a 429 above the retry-after cap', () => leaky(429, {'retry-after': '120'})],
    ['a connection timeout', () => leaky(0, {}, 'APIConnectionTimeoutError')],
    ['a raw transport error', () => new Error(`socket hang up while sending ${COMPLAINT}`)],
  ];

  it.each(paths)('should log no substring of the complaint or the key on %s', async (_label, make) => {
    openaiMock.create.mockRejectedValue(make());

    const err = (await client.createJson(request).catch((e: unknown) => e)) as Error;

    const logged = allLogArgs(logger);
    expect(logged).not.toContain('zzsecretmarkerzz');
    expect(logged).not.toContain(COMPLAINT);
    expect(logged).not.toContain(API_KEY);
    expect(logged).not.toContain('Bearer');
    expect(logged).not.toContain('PATIENT_COMPLAINT');
    // …and the raw SDK error never escapes the folder: the thrown error carries a FIXED message.
    expect(isLlmError(err)).toBe(true);
    expect(err.message).not.toContain('zzsecretmarkerzz');
    expect(JSON.stringify(Object.getOwnPropertyNames(err))).not.toContain('response');
  });

  it('should log only allow-listed provider fields, never `message` or `stack`', async () => {
    openaiMock.create.mockRejectedValue(leaky(500));
    await client.createJson(request).catch(() => undefined);

    const calls = [...logger.warn.mock.calls, ...logger.error.mock.calls] as Array<
      [string, Record<string, unknown>]
    >;
    expect(calls.length).toBeGreaterThan(0);
    for (const [, meta] of calls) {
      const keys = Object.keys(meta);
      expect(keys).not.toContain('message');
      expect(keys).not.toContain('stack');
      expect(keys).not.toContain('err');
      expect(keys).not.toContain('error');
    }
  });
});
