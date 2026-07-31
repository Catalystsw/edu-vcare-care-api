import {
  incompleteResponse,
  okResponse,
  openaiMock,
  refusalResponse,
  resetOpenAi,
  resetRedis,
  VALID_OUTPUT,
} from './support';

// Unit: the OUTCOME MAPPING table (ai spec §4.3, binding). The SDK is mocked; nothing is spent.
// Two properties matter most here:
//   • an `incomplete` response is NEVER parsed — it is a hard failure, not a partial result;
//   • a refusal's MESSAGE never crosses the seam, because it can echo the patient's own words.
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

import {LlmClient, MAX_OUTPUT_CHARS} from '../../../../src/lib/llm-client/llm-client';
import {isLlmError} from '../../../../src/lib/llm-client/errors';
import {allLogArgs, makeLogger, type SpyLogger} from './support';

const request = {
  instructions: 'SYSTEM',
  input: 'chest tightness for two days',
  schemaName: 'complaint_parse',
  schema: {type: 'object'} as Readonly<Record<string, unknown>>,
  maxOutputTokens: 600,
  userHash: 'hash',
  correlationId: 'cid-1',
};

let logger: SpyLogger;
let client: LlmClient;

beforeEach(() => {
  resetOpenAi();
  resetRedis();
  logger = makeLogger();
  client = new LlmClient(logger);
  // Silence the jittered backoff so the availability paths below do not spend real wall-clock time.
  // The retry POLICY itself (how many attempts, and how long we wait) is asserted in
  // llm-client.retry.test.ts, where the sleep is inspected rather than skipped.
  jest
    .spyOn(LlmClient.prototype as unknown as {sleep: () => Promise<void>}, 'sleep')
    .mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function expectLlmError(code: string): Promise<{code: string; usage?: {totalTokens: number}}> {
  const err = await client.createJson(request).catch((e: unknown) => e);
  expect(isLlmError(err)).toBe(true);
  const llmError = err as {code: string; message: string; usage?: {totalTokens: number}};
  expect(llmError.code).toBe(code);
  return llmError;
}

describe('LlmClient.createJson — outcome mapping (ai spec §4.3)', () => {
  it('should return kind:"ok" with the text, usage, served model and response id', async () => {
    openaiMock.create.mockResolvedValue(okResponse());

    const outcome = await client.createJson(request);

    expect(outcome).toMatchObject({
      kind: 'ok',
      text: VALID_OUTPUT,
      model: 'gpt-5.4-mini-2026-03-17',
      responseId: 'resp_ok',
      usage: {inputTokens: 300, outputTokens: 40, totalTokens: 331},
    });
    expect(outcome.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('should reconcile on the provider-reported total, not input+output (as-built #1)', async () => {
    // Prompt caching makes the sum diverge from the charged total; `total_tokens` is what is billed.
    openaiMock.create.mockResolvedValue(
      okResponse(VALID_OUTPUT, {usage: {input_tokens: 300, output_tokens: 40, total_tokens: 331}}),
    );
    const outcome = await client.createJson(request);
    expect(outcome.usage.totalTokens).toBe(331);
    expect(outcome.usage.inputTokens + outcome.usage.outputTokens).not.toBe(331);
  });

  it('should fall back to input+output when the provider omits total_tokens', async () => {
    openaiMock.create.mockResolvedValue(
      okResponse(VALID_OUTPUT, {usage: {input_tokens: 100, output_tokens: 25}}),
    );
    const outcome = await client.createJson(request);
    expect(outcome.usage.totalTokens).toBe(125);
  });

  it('should report zero usage rather than NaN when the provider omits usage entirely', async () => {
    openaiMock.create.mockResolvedValue(okResponse(VALID_OUTPUT, {usage: undefined}));
    const outcome = await client.createJson(request);
    expect(outcome.usage).toEqual({inputTokens: 0, outputTokens: 0, totalTokens: 0});
  });

  it('should map a refusal content part to kind:"refused" and DISCARD the refusal message', async () => {
    openaiMock.create.mockResolvedValue(refusalResponse());

    const outcome = await client.createJson(request);

    expect(outcome).toMatchObject({
      kind: 'refused',
      reason: 'model_refusal',
      usage: {inputTokens: 120, outputTokens: 0, totalTokens: 120},
    });
    expect(JSON.stringify(outcome)).not.toContain('I cannot help with that');
    expect(allLogArgs(logger)).not.toContain('I cannot help with that');
  });

  it('should map a content-filtered `incomplete` response to kind:"refused"', async () => {
    openaiMock.create.mockResolvedValue(incompleteResponse('content_filter'));
    const outcome = await client.createJson(request);
    expect(outcome).toMatchObject({kind: 'refused', reason: 'content_filter'});
  });

  it('should map a truncated response to kind:"incomplete" and never parse its text', async () => {
    const parseSpy = jest.spyOn(JSON, 'parse');
    openaiMock.create.mockResolvedValue(incompleteResponse('max_output_tokens'));

    const outcome = await client.createJson(request);

    expect(outcome).toMatchObject({
      kind: 'incomplete',
      reason: 'max_output_tokens',
      // usage is present on EVERY outcome — reconcile needs the truth even when nothing is usable.
      usage: {inputTokens: 300, outputTokens: 600, totalTokens: 900},
    });
    expect(outcome).not.toHaveProperty('text');
    expect(parseSpy.mock.calls.map(([t]) => t)).not.toContain('{"symptoms":["ches');
    parseSpy.mockRestore();
  });

  it('should default an unnamed incomplete reason to "unknown" rather than guessing', async () => {
    openaiMock.create.mockResolvedValue(
      incompleteResponse('x', {incomplete_details: undefined}),
    );
    const outcome = await client.createJson(request);
    expect(outcome).toMatchObject({kind: 'incomplete', reason: 'unknown'});
  });

  it('should check the refusal BEFORE the status, so a refusal can never be read as content', async () => {
    openaiMock.create.mockResolvedValue(
      refusalResponse({status: 'incomplete', incomplete_details: {reason: 'max_output_tokens'}}),
    );
    const outcome = await client.createJson(request);
    expect(outcome.kind).toBe('refused');
  });

  describe('unusable content on a HEALTHY provider ⇒ LlmOutputInvalid (502)', () => {
    it('should throw when a completed response carries no text part', async () => {
      openaiMock.create.mockResolvedValue(okResponse('', {output: [], output_text: ''}));
      const err = await expectLlmError('LlmOutputInvalid');
      expect(err.usage?.totalTokens).toBe(331);
    });

    it('should throw when the text exceeds MAX_OUTPUT_CHARS, without logging the text', async () => {
      openaiMock.create.mockResolvedValue(okResponse('x'.repeat(MAX_OUTPUT_CHARS + 1)));
      await expectLlmError('LlmOutputInvalid');
      const logged = allLogArgs(logger);
      expect(logged).toContain('outputChars');
      expect(logged).not.toContain('xxxxxxxxxx');
    });

    it('should fall back to the SDK output_text convenience field when item shapes are unfamiliar', async () => {
      openaiMock.create.mockResolvedValue(
        okResponse(VALID_OUTPUT, {output: [{type: 'weird'}], output_text: VALID_OUTPUT}),
      );
      const outcome = await client.createJson(request);
      expect(outcome).toMatchObject({kind: 'ok', text: VALID_OUTPUT});
    });
  });

  describe('a provider-side failure ⇒ LlmUnavailable (503), carrying usage for the refund', () => {
    it('should throw when status is "failed"', async () => {
      openaiMock.create.mockResolvedValue(okResponse(VALID_OUTPUT, {status: 'failed'}));
      const err = await expectLlmError('LlmUnavailable');
      // The refund needs the provider's own numbers even for a failed response — and for ALL the
      // attempts it billed. A `status:'failed'` response is retried once, so this mock produced two
      // billed attempts of 331 tokens each; reporting only the last would under-count real spend.
      expect(openaiMock.create).toHaveBeenCalledTimes(2);
      expect(err.usage?.totalTokens).toBe(331 * 2);
    });

    it('should throw when the response carries an `error` object', async () => {
      openaiMock.create.mockResolvedValue(
        okResponse(VALID_OUTPUT, {error: {code: 'server_error', message: 'oops'}}),
      );
      await expectLlmError('LlmUnavailable');
    });

    it('should treat a MISSING status as unavailable, never as completed (as-built #11)', async () => {
      // Guessing "completed" would let a truncated body be parsed, which §4.3 forbids absolutely.
      openaiMock.create.mockResolvedValue(okResponse(VALID_OUTPUT, {status: undefined}));
      await expectLlmError('LlmUnavailable');
    });

    it('should treat an unexpected status (queued/cancelled) as unavailable', async () => {
      openaiMock.create.mockResolvedValue(okResponse(VALID_OUTPUT, {status: 'cancelled'}));
      await expectLlmError('LlmUnavailable');
    });
  });

  it('should carry a FIXED message on every error — never provider text (ADR 0011)', async () => {
    openaiMock.create.mockResolvedValue(okResponse(VALID_OUTPUT, {status: 'failed'}));
    const err = (await client.createJson(request).catch((e: unknown) => e)) as Error;
    expect(err.message).toBe('LLM provider unavailable');
    expect(err.message).not.toContain('chest tightness');
  });
});
