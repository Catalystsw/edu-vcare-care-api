// Side-effect module imported FIRST by tests/integration/ai.integration.test.ts, before any `src`
// module, so `lib/config/env` (which parses process.env exactly once at import) sees these values.
// `src/app/ai/routes.ts` also captures the RPM ceilings at import time, so ordering is load-bearing.
//
// NO TEST MAY EVER SPEND A REAL TOKEN (ai spec §16.2). Two independent guarantees:
//   1. the base URL points at the LOOPBACK stub started by the suite — `api.openai.com` is
//      unreachable from this configuration;
//   2. the key is the obviously-fake test value, never the operator's real `OPENAI_KEY` from `.env`
//      (which dotenv cannot inject, because tests/setup.ts already set the variable).
// The suite additionally re-asserts both in `beforeAll` and fails outright if either drifts.

// The loopback stub provider's port (matches .env.test.example).
export const AI_STUB_PORT = 4010;

process.env.AI_ENABLED = 'true';
process.env.OPENAI_KEY = 'sk-test-not-a-real-key';
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${AI_STUB_PORT}/v1`;
process.env.OPENAI_MODEL = 'gpt-stub-2026-01-01';
process.env.OPENAI_MAX_OUTPUT_TOKENS = '600';
// Short, so a stub that never answers cannot stall the suite.
process.env.OPENAI_TIMEOUT_MS = '2000';
process.env.OPENAI_PRICE_PER_1M_INPUT = '0';
process.env.OPENAI_PRICE_PER_1M_OUTPUT = '0';
// Low enough that the admission-control breach is one extra request away, high enough that the other
// cases in the suite are never throttled by accident.
process.env.AI_USER_RPM = '5';
process.env.AI_IP_RPM = '500';
process.env.AI_USER_DAILY_TOKEN_BUDGET = '20000';
process.env.AI_GLOBAL_DAILY_TOKEN_BUDGET = '1000000';
process.env.AI_RETENTION_DAYS = '30';
