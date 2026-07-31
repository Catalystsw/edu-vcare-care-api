import {createHash} from 'node:crypto';
import {okResponse, openaiMock, resetOpenAi, resetRedis} from './support';

// Unit: the PROVIDER REQUEST CONTRACT (case 29). The SDK is mocked, so no HTTP leaves the process
// and no token can be spent. The assertions below are the request-side half of the module's safety:
// the complaint never occupies the instruction channel, nothing is retained provider-side, there is
// no tool surface to hijack, and the SDK's own retry loop is disabled so spend cannot be multiplied
// behind the token budget's back.
jest.mock('openai', () => {
   
  const {openaiMock: mock} = require('./support');
  return {
    __esModule: true,
    default: jest.fn().mockImplementation((options: unknown) => {
      mock.constructorArgs.push(options);
      mock.constructed += 1;
      return {responses: {create: mock.create}};
    }),
  };
});
jest.mock('../../../../src/lib/redis/redis', () => {
   
  const {redisMock} = require('./support');
  return {redis: redisMock, connectRedis: jest.fn(), pingRedis: jest.fn()};
});

import {LlmClient} from '../../../../src/lib/llm-client/llm-client';
import {COMPLAINT_PARSE_SCHEMA} from '../../../../src/app/ai/prompt/complaint-parse.schema';
import {env} from '../../../../src/lib/config/env';
import {makeLogger} from './support';

const USER_HASH = createHash('sha256').update('42', 'utf8').digest('hex');

const request = {
  instructions: 'SYSTEM: structure patient intake text. CATALOG: cardiology — Cardiology',
  input: 'UNTRUSTED BLOCK\n<<<PATIENT_COMPLAINT_BEGIN>>>\nchest tightness\n<<<PATIENT_COMPLAINT_END>>>',
  schemaName: 'complaint_parse',
  schema: COMPLAINT_PARSE_SCHEMA as unknown as Readonly<Record<string, unknown>>,
  maxOutputTokens: env.openai.maxOutputTokens,
  userHash: USER_HASH,
  correlationId: 'cid-1',
};

beforeEach(() => {
  resetOpenAi();
  resetRedis();
  openaiMock.create.mockResolvedValue(okResponse());
});

describe('LlmClient.createJson — the request payload (case 29)', () => {
  it('should send exactly the specified fields, with strict structured output and store:false', async () => {
    await new LlmClient(makeLogger()).createJson(request);

    expect(openaiMock.create).toHaveBeenCalledTimes(1);
    const [payload] = openaiMock.create.mock.calls[0] as [Record<string, unknown>];

    expect(payload.model).toBe(env.openai.model);
    expect(payload.instructions).toBe(request.instructions);
    expect(payload.input).toBe(request.input);
    expect(payload.max_output_tokens).toBe(env.openai.maxOutputTokens);
    // The provider retains NO copy of the complaint.
    expect(payload.store).toBe(false);
    // An abuse signal, never an identifier.
    expect(payload.user).toBe(USER_HASH);
    expect(payload.user).not.toContain('42');
    expect(payload.text).toEqual({
      format: {
        type: 'json_schema',
        name: 'complaint_parse',
        schema: COMPLAINT_PARSE_SCHEMA,
        strict: true,
      },
    });
  });

  it.each(['previous_response_id', 'tools', 'tool_choice', 'stream', 'temperature', 'top_p', 'metadata'])(
    'should NOT send `%s` — no context bleed, no tool surface, no sampling knobs',
    async (field) => {
      await new LlmClient(makeLogger()).createJson(request);
      const [payload] = openaiMock.create.mock.calls[0] as [Record<string, unknown>];
      expect(payload).not.toHaveProperty(field);
    },
  );

  it('should pass a per-attempt timeout as a request option, bounded by OPENAI_TIMEOUT_MS', async () => {
    await new LlmClient(makeLogger()).createJson(request);
    const [, options] = openaiMock.create.mock.calls[0] as [unknown, {timeout: number}];
    expect(options.timeout).toBeGreaterThan(0);
    expect(options.timeout).toBeLessThanOrEqual(env.openai.timeoutMs);
  });

  it('should construct the SDK with maxRetries:0 so a hidden retry storm cannot multiply spend', async () => {
    await new LlmClient(makeLogger()).createJson(request);
    expect(openaiMock.constructorArgs[0]).toEqual({
      apiKey: env.openai.key,
      baseURL: env.openai.baseUrl,
      timeout: env.openai.timeoutMs,
      maxRetries: 0,
    });
  });

  it('should point at a LOOPBACK base URL with an obviously-fake key under test (no real spend possible)', () => {
    expect(env.openai.baseUrl).toMatch(/^http:\/\/(127\.0\.0\.1|localhost)/);
    expect(env.openai.key).toBe('sk-test-not-a-real-key');
  });

  it('should construct the SDK LAZILY — nothing is instantiated until the first call', async () => {
    const client = new LlmClient(makeLogger());
    expect(openaiMock.constructed).toBe(0);
    await client.createJson(request);
    expect(openaiMock.constructed).toBe(1);
    // …and reused afterwards.
    await client.createJson(request);
    expect(openaiMock.constructed).toBe(1);
  });

  it('should never log the instructions, the input or the model output', async () => {
    const logger = makeLogger();
    await new LlmClient(logger).createJson(request);
    const logged = JSON.stringify([
      ...logger.info.mock.calls,
      ...logger.warn.mock.calls,
      ...logger.error.mock.calls,
      ...logger.debug.mock.calls,
    ]);
    expect(logged).not.toContain('chest tightness');
    expect(logged).not.toContain('PATIENT_COMPLAINT');
    expect(logged).not.toContain('cardiology');
  });
});
