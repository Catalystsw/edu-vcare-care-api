// Shared test doubles for the LlmClient unit suite (CLAUDE.md §12 — mocks live only in unit tests).
// The `openai` SDK and the shared Redis client are mocked once per test file via
//   jest.mock('openai', () => { const {openaiMock} = require('./support'); … })
// so every file drives the same in-memory fakes. NO TEST MAY EVER REACH api.openai.com or spend a
// real token: the SDK is never constructed for real here, and `tests/setup.ts` additionally pins
// OPENAI_KEY to an obviously-fake value and OPENAI_BASE_URL to loopback.
import type {Logger} from '../../../../src/lib/logger/logger';

export interface OpenAiMock {
  create: jest.Mock;
  constructorArgs: unknown[];
  constructed: number;
}

export const openaiMock: OpenAiMock = {
  create: jest.fn(),
  constructorArgs: [],
  constructed: 0,
};

export function resetOpenAi(): void {
  openaiMock.create.mockReset();
  openaiMock.constructorArgs.length = 0;
  openaiMock.constructed = 0;
}

 
export const redisMock: any = {
  get: jest.fn(),
  set: jest.fn(),
  del: jest.fn(),
};

export function resetRedis(): void {
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue('OK');
  redisMock.del.mockReset().mockResolvedValue(1);
}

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

// Every metadata object handed to the logger, flattened — the haystack for leak assertions.
export function allLogArgs(logger: SpyLogger): string {
  return JSON.stringify([
    ...logger.info.mock.calls,
    ...logger.warn.mock.calls,
    ...logger.error.mock.calls,
    ...logger.debug.mock.calls,
    ...logger.log.mock.calls,
  ]);
}

// ── Provider payload builders ────────────────────────────────────────────────────────────────

export const VALID_OUTPUT = JSON.stringify({
  symptoms: ['chest tightness'],
  durationDays: 2,
  urgency: 'soon',
  suggestedSpecialtySlug: 'cardiology',
  redFlag: false,
});

export function okResponse(text = VALID_OUTPUT, overrides: Record<string, unknown> = {}) {
  return {
    id: 'resp_ok',
    model: 'gpt-5.4-mini-2026-03-17',
    status: 'completed',
    output: [{type: 'message', content: [{type: 'output_text', text}]}],
    usage: {input_tokens: 300, output_tokens: 40, total_tokens: 331},
    ...overrides,
  };
}

export function refusalResponse(overrides: Record<string, unknown> = {}) {
  return {
    id: 'resp_refusal',
    model: 'gpt-5.4-mini-2026-03-17',
    status: 'completed',
    // The refusal MESSAGE echoes user content — it must never leave the seam.
    output: [{type: 'message', content: [{type: 'refusal', refusal: 'I cannot help with that'}]}],
    usage: {input_tokens: 120, output_tokens: 0, total_tokens: 120},
    ...overrides,
  };
}

export function incompleteResponse(reason: string, overrides: Record<string, unknown> = {}) {
  return {
    id: 'resp_incomplete',
    model: 'gpt-5.4-mini-2026-03-17',
    status: 'incomplete',
    incomplete_details: {reason},
    output: [{type: 'message', content: [{type: 'output_text', text: '{"symptoms":["ches'}]}],
    usage: {input_tokens: 300, output_tokens: 600, total_tokens: 900},
    ...overrides,
  };
}

// An SDK-shaped APIError. `message` deliberately EMBEDS the serialized request body — i.e. the
// patient's complaint — which is exactly the leak sanitize.ts exists to close (ai spec §4.5).
export function apiError(options: {
  status?: number;
  name?: string;
  message?: string;
  headers?: Record<string, string>;
  code?: string;
  type?: string;
  requestID?: string;
}): Error {
  // A per-case Error SUBCLASS, so `err.constructor.name` is the SDK class name the sanitizer reads
  // (never by mutating the global Error constructor).
  const Ctor = class extends Error {};
  Object.defineProperty(Ctor, 'name', {value: options.name ?? 'APIError'});
  const err = new Ctor(options.message ?? 'provider rejected the request');
  return Object.assign(err, {
    status: options.status,
    headers: options.headers,
    code: options.code,
    type: options.type,
    requestID: options.requestID,
  });
}
