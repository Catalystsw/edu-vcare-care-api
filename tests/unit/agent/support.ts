// Shared test doubles for the booking-agent unit suite (CLAUDE.md §12 — mocks live ONLY in unit
// tests). Every collaborator of BookingAgentService is faked here: the tools service, the AI spend
// guard, ConsultationsService, AuditService, the LlmClient and the logger — plus the shared Redis
// client, because `AgentSessions` is constructed inside the service and talks to it directly.
//
// Nothing here reaches Postgres, Redis or a provider. No token is ever spent.
import type {LlmToolOutcome, LlmUsage} from '../../../src/lib/llm-client/types';
import type {AgentProposal, AgentSession} from '../../../src/app/ai/agent/types';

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

export interface SpyLogger {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
  debug: jest.Mock;
  log: jest.Mock;
}

export function makeLogger(): SpyLogger {
  return {info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), log: jest.fn()};
}

// Every metadata object handed to the logger, flattened — the haystack for leak assertions.
export function allLogArgs(logger: SpyLogger): string {
  return JSON.stringify([
    ...logger.info.mock.calls,
    ...logger.warn.mock.calls,
    ...logger.error.mock.calls,
    ...logger.debug.mock.calls,
  ]);
}

// ── Provider-outcome builders ────────────────────────────────────────────────────────────────

export const usage = (input = 100, output = 20, total = 120): LlmUsage => ({
  inputTokens: input,
  outputTokens: output,
  totalTokens: total,
});

const base = (u: LlmUsage) => ({usage: u, model: 'gpt-stub', responseId: 'resp_1', latencyMs: 12});

export function textOutcome(text: string, u: LlmUsage = usage()): LlmToolOutcome {
  return {kind: 'text', text, ...base(u)};
}

export function toolCallsOutcome(
  calls: Array<{callId: string; name: string; argumentsJson: string}>,
  u: LlmUsage = usage(),
): LlmToolOutcome {
  return {kind: 'tool_calls', calls, ...base(u)};
}

export function refusedOutcome(u: LlmUsage = usage()): LlmToolOutcome {
  return {kind: 'refused', reason: 'model_refusal', ...base(u)};
}

export function incompleteOutcome(u: LlmUsage = usage()): LlmToolOutcome {
  return {kind: 'incomplete', reason: 'max_output_tokens', ...base(u)};
}

// ── Session / proposal fixtures ──────────────────────────────────────────────────────────────

export const DOCTOR_ID = '11111111-1111-4111-8111-111111111111';
export const TYPE_ID = '22222222-2222-4222-8222-222222222222';
export const OTHER_TYPE_ID = '33333333-3333-4333-8333-333333333333';
export const OTHER_DOCTOR_ID = '44444444-4444-4444-8444-444444444444';
export const SLOT_INSTANT = '2026-09-10T14:47:00.000Z';

export function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    userId: 42,
    items: [],
    grounding: {doctorIds: [], typeKeys: [], slotKeys: [], quotedInstants: [], quotedLocalTimes: []},
    proposal: null,
    createdAtMs: Date.now(),
    turns: 0,
    ...overrides,
  };
}

export function makeProposal(overrides: Partial<AgentProposal> = {}): AgentProposal {
  return {
    proposalId: '55555555-5555-4555-8555-555555555555',
    doctorId: DOCTOR_ID,
    doctorName: 'Dr Ada',
    typeId: TYPE_ID,
    typeName: 'Follow-up',
    // Far in the future so the confirm path's staleness check passes by default.
    startsAt: '2099-01-01T09:00:00.000Z',
    endsAt: '2099-01-01T09:30:00.000Z',
    durationMinutes: 30,
    price: 5_000,
    currency: 'USD',
    doctorTimezone: 'Europe/London',
    createdAtMs: Date.now(),
    ...overrides,
  };
}
