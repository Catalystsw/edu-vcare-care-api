import {okResponse, openaiMock, refusalResponse, resetOpenAi, resetRedis} from './support';

// Unit: the TOOL-CALLING surface of the provider seam (docs/booking-agent/spec.md §4). The SDK is
// mocked; nothing is spent.
//
// Two properties carry the module's safety story:
//   • TOOL CALLS WIN over text in the same response — a model that narrates AND calls a tool is
//     still mid-turn, so returning its text would end the loop early and silently drop the call;
//   • usage ACCUMULATES across a retried attempt — a retried attempt is not a free attempt, and
//     under-counting spend is the unsafe direction for the token budget (ADR 0012).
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
import {env} from '../../../../src/lib/config/env';
import type {LlmConversationItem, LlmToolDefinition} from '../../../../src/lib/llm-client/types';
import {makeLogger, type SpyLogger} from './support';

const TOOLS: LlmToolDefinition[] = [
  {
    name: 'search_doctors',
    description: 'Search for eligible doctors.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {specialty: {type: ['string', 'null']}},
      required: ['specialty'],
    },
  },
];

const ITEMS: LlmConversationItem[] = [
  {kind: 'user', text: '<<<PATIENT_MESSAGE\nI need a cardiologist\nPATIENT_MESSAGE>>>'},
  {kind: 'assistant', text: 'Let me look.'},
  {kind: 'tool_call', callId: 'call_1', name: 'search_doctors', argumentsJson: '{"specialty":"cardiology"}'},
  {kind: 'tool_result', callId: 'call_1', outputJson: '{"ok":true,"doctors":[]}'},
];

const request = {
  instructions: 'SYSTEM',
  items: ITEMS,
  tools: TOOLS,
  maxOutputTokens: 800,
  userHash: 'a'.repeat(64),
  correlationId: 'cid-agent',
  timeoutMs: 20_000,
};

// A Responses-API item for a function call.
function functionCall(overrides: Record<string, unknown> = {}) {
  return {
    type: 'function_call',
    call_id: 'call_9',
    name: 'find_available_slots',
    arguments: '{"doctorId":"d","typeId":"t"}',
    ...overrides,
  };
}

function toolResponse(output: unknown[], overrides: Record<string, unknown> = {}) {
  return okResponse('', {output, output_text: '', ...overrides});
}

let logger: SpyLogger;
let client: LlmClient;

beforeEach(() => {
  resetOpenAi();
  resetRedis();
  logger = makeLogger();
  client = new LlmClient(logger);
  // The retry POLICY is asserted in llm-client.retry.test.ts; here the sleep is silenced so the
  // availability paths cost no wall-clock time.
  jest
    .spyOn(LlmClient.prototype as unknown as {sleep: () => Promise<void>}, 'sleep')
    .mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('LlmClient.createWithTools — outcome mapping', () => {
  it('should return kind:"tool_calls" with the raw arguments, usage, model and response id', async () => {
    openaiMock.create.mockResolvedValue(toolResponse([functionCall()]));

    const outcome = await client.createWithTools(request);

    expect(outcome).toMatchObject({
      kind: 'tool_calls',
      model: 'gpt-5.4-mini-2026-03-17',
      responseId: 'resp_ok',
      usage: {inputTokens: 300, outputTokens: 40, totalTokens: 331},
    });
    expect(outcome.kind === 'tool_calls' && outcome.calls).toEqual([
      {callId: 'call_9', name: 'find_available_slots', argumentsJson: '{"doctorId":"d","typeId":"t"}'},
    ]);
  });

  it('should let TOOL CALLS WIN over text emitted in the same response', async () => {
    openaiMock.create.mockResolvedValue(
      toolResponse(
        [
          {type: 'message', content: [{type: 'output_text', text: 'Let me check availability.'}]},
          functionCall(),
        ],
        {output_text: 'Let me check availability.'},
      ),
    );

    const outcome = await client.createWithTools(request);

    // Returning the narration here would end the caller's loop and drop the call entirely.
    expect(outcome.kind).toBe('tool_calls');
    expect(outcome).not.toHaveProperty('text');
  });

  it('should return every requested call, in order', async () => {
    openaiMock.create.mockResolvedValue(
      toolResponse([
        functionCall({call_id: 'a', name: 'search_doctors'}),
        functionCall({call_id: 'b', name: 'find_available_slots'}),
      ]),
    );

    const outcome = await client.createWithTools(request);

    expect(outcome.kind === 'tool_calls' && outcome.calls.map((c) => c.callId)).toEqual(['a', 'b']);
  });

  it('should SKIP a malformed function_call item rather than inventing a call id', async () => {
    openaiMock.create.mockResolvedValue(
      toolResponse([
        functionCall({call_id: undefined}),
        functionCall({name: 42}),
        functionCall({call_id: 'good'}),
      ]),
    );

    const outcome = await client.createWithTools(request);

    expect(outcome.kind === 'tool_calls' && outcome.calls.map((c) => c.callId)).toEqual(['good']);
  });

  it('should blank an OVERSIZE argument blob, so the caller fails cleanly into a tool error', async () => {
    openaiMock.create.mockResolvedValue(
      toolResponse([functionCall({arguments: 'x'.repeat(MAX_OUTPUT_CHARS + 1)})]),
    );

    const outcome = await client.createWithTools(request);

    // Never half an object: '' makes the caller's JSON.parse fail, which is a recoverable tool error.
    expect(outcome.kind === 'tool_calls' && outcome.calls[0].argumentsJson).toBe('');
  });

  it('should return kind:"text" when the model answers instead of calling a tool', async () => {
    openaiMock.create.mockResolvedValue(okResponse('Which specialty do you need?'));

    const outcome = await client.createWithTools(request);

    expect(outcome).toMatchObject({kind: 'text', text: 'Which specialty do you need?'});
  });

  it('should map a refusal to kind:"refused" and DISCARD the refusal message', async () => {
    openaiMock.create.mockResolvedValue(refusalResponse());

    const outcome = await client.createWithTools(request);

    expect(outcome).toMatchObject({kind: 'refused', reason: 'model_refusal'});
    expect(JSON.stringify(outcome)).not.toContain('I cannot help with that');
  });

  it('should check the refusal BEFORE any tool call, so a refused turn is never executed', async () => {
    openaiMock.create.mockResolvedValue(
      toolResponse([
        {type: 'message', content: [{type: 'refusal', refusal: 'I cannot help with that'}]},
        functionCall(),
      ]),
    );

    const outcome = await client.createWithTools(request);

    expect(outcome.kind).toBe('refused');
  });

  it('should map a TRUNCATED turn to kind:"incomplete", even when it carries a complete-looking call', async () => {
    openaiMock.create.mockResolvedValue(
      toolResponse([functionCall()], {
        status: 'incomplete',
        incomplete_details: {reason: 'max_output_tokens'},
      }),
    );

    const outcome = await client.createWithTools(request);

    // The model may have been mid-way through a SECOND call we would silently never execute.
    expect(outcome).toMatchObject({kind: 'incomplete', reason: 'max_output_tokens'});
  });

  it('should map a content-filtered incomplete response to kind:"refused"', async () => {
    openaiMock.create.mockResolvedValue(
      toolResponse([], {status: 'incomplete', incomplete_details: {reason: 'content_filter'}}),
    );

    const outcome = await client.createWithTools(request);

    expect(outcome).toMatchObject({kind: 'refused', reason: 'content_filter'});
  });

  it('should throw LlmOutputInvalid when a completed turn has neither a tool call nor usable text', async () => {
    openaiMock.create.mockResolvedValue(toolResponse([]));

    const err = (await client.createWithTools(request).catch((e: unknown) => e)) as {
      code: string;
      usage?: {totalTokens: number};
    };

    expect(isLlmError(err)).toBe(true);
    expect(err.code).toBe('LlmOutputInvalid');
    // The refund still needs the provider's own numbers.
    expect(err.usage?.totalTokens).toBe(331);
    expect(logger.warn).toHaveBeenCalledWith(
      'LLM tool turn produced neither a tool call nor usable text',
      expect.any(Object),
    );
  });

  it('should treat an unexpected status as unavailable rather than guessing', async () => {
    openaiMock.create.mockResolvedValue(toolResponse([functionCall()], {status: 'cancelled'}));

    const err = (await client.createWithTools(request).catch((e: unknown) => e)) as {code: string};

    expect(err.code).toBe('LlmUnavailable');
  });
});

describe('LlmClient.createWithTools — usage accumulates across a retried attempt', () => {
  it('should report BOTH attempts’ tokens when the first attempt failed provider-side', async () => {
    openaiMock.create
      .mockResolvedValueOnce(toolResponse([functionCall()], {status: 'failed'}))
      .mockResolvedValueOnce(toolResponse([functionCall()]));

    const outcome = await client.createWithTools(request);

    expect(openaiMock.create).toHaveBeenCalledTimes(2);
    expect(outcome.kind).toBe('tool_calls');
    // 331 + 331 — reporting only the last attempt would under-count real spend.
    expect(outcome.usage.totalTokens).toBe(662);
  });

  it('should attach the accumulated spend to the error when the retry also fails', async () => {
    openaiMock.create.mockResolvedValue(toolResponse([], {status: 'failed'}));

    const err = (await client.createWithTools(request).catch((e: unknown) => e)) as {
      code: string;
      usage?: {totalTokens: number};
    };

    expect(err.code).toBe('LlmUnavailable');
    expect(err.usage?.totalTokens).toBe(662);
  });
});

describe('LlmClient.createWithTools — what goes on the wire', () => {
  beforeEach(() => {
    openaiMock.create.mockResolvedValue(toolResponse([functionCall()]));
  });

  const sentBody = () => openaiMock.create.mock.calls[0][0] as Record<string, unknown>;

  it('should send store:false, the hashed user, the model and the caller’s output ceiling', async () => {
    await client.createWithTools(request);

    expect(sentBody()).toMatchObject({
      model: env.openai.model,
      store: false,
      user: request.userHash,
      max_output_tokens: 800,
      tool_choice: 'auto',
    });
    // No cross-user context bleed by construction; conversation state is OURS, in Redis.
    expect(sentBody()).not.toHaveProperty('previous_response_id');
    expect(sentBody()).not.toHaveProperty('stream');
    // Forcing a JSON schema would fight the tool channel — the reply is prose the patient reads.
    expect(sentBody()).not.toHaveProperty('text');
  });

  it('should declare every tool with strict:true and type "function"', async () => {
    await client.createWithTools(request);

    expect(sentBody().tools).toEqual([
      {
        type: 'function',
        name: 'search_doctors',
        description: 'Search for eligible doctors.',
        parameters: TOOLS[0].parameters,
        strict: true,
      },
    ]);
  });

  it('should apply the per-call timeout override rather than the global default', async () => {
    await client.createWithTools(request);
    expect(openaiMock.create.mock.calls[0][1]).toMatchObject({timeout: 20_000});
  });

  it('should map every conversation item to the provider’s own shape', async () => {
    await client.createWithTools(request);

    expect(sentBody().input).toEqual([
      {role: 'user', content: '<<<PATIENT_MESSAGE\nI need a cardiologist\nPATIENT_MESSAGE>>>'},
      {role: 'assistant', content: 'Let me look.'},
      {
        type: 'function_call',
        call_id: 'call_1',
        name: 'search_doctors',
        arguments: '{"specialty":"cardiology"}',
      },
      {type: 'function_call_output', call_id: 'call_1', output: '{"ok":true,"doctors":[]}'},
    ]);
  });

  it('should send the instructions in the TRUSTED channel only', async () => {
    await client.createWithTools(request);
    expect(sentBody().instructions).toBe('SYSTEM');
    expect(String(sentBody().instructions)).not.toContain('cardiologist');
  });
});
