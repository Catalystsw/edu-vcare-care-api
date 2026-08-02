// Side-effect module imported FIRST by tests/integration/booking-agent.integration.test.ts, before
// any `src` module: `lib/config/env` parses process.env exactly once at import, and both
// `src/app/ai/routes.ts` and `src/app/ai/agent/routes.ts` capture the RPM ceilings at import time,
// so the ordering is load-bearing.
//
// NO TEST MAY EVER SPEND A REAL TOKEN. Two independent guarantees, re-asserted in `beforeAll`:
//   1. the base URL points at the LOOPBACK stub this suite starts — `api.openai.com` is unreachable
//      from this configuration;
//   2. the key is the obviously-fake test value, never an operator's real `OPENAI_KEY`.

// A port of its own, so this suite can never collide with the complaint-parse suite's stub.
export const AGENT_STUB_PORT = 4011;

process.env.AI_ENABLED = 'true';
process.env.BOOKING_AGENT_ENABLED = 'true';
process.env.OPENAI_KEY = 'sk-test-not-a-real-key';
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${AGENT_STUB_PORT}/v1`;
process.env.OPENAI_MODEL = 'gpt-stub-2026-01-01';
process.env.OPENAI_MAX_OUTPUT_TOKENS = '600';
// Short, so a stub that never answers cannot stall the suite.
process.env.OPENAI_TIMEOUT_MS = '2000';
process.env.OPENAI_PRICE_PER_1M_INPUT = '0';
process.env.OPENAI_PRICE_PER_1M_OUTPUT = '0';

// The agent's own per-turn caps. Deliberately small: a scripted turn here is at most
// search → slots → propose → text, i.e. four model calls.
process.env.BOOKING_AGENT_MAX_MODEL_CALLS = '4';
process.env.BOOKING_AGENT_MAX_TOOL_CALLS = '8';
process.env.BOOKING_AGENT_MAX_OUTPUT_TOKENS = '800';
process.env.BOOKING_AGENT_TIMEOUT_MS = '5000';

// High enough that no case in this suite is throttled by accident — admission control has its own
// dedicated coverage in the complaint-parse suite.
process.env.AI_USER_RPM = '200';
process.env.AI_IP_RPM = '2000';
process.env.AI_USER_DAILY_TOKEN_BUDGET = '2000000';
process.env.AI_GLOBAL_DAILY_TOKEN_BUDGET = '20000000';
process.env.AI_RETENTION_DAYS = '30';
