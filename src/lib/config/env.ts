import path from 'path';
import {config} from 'dotenv';
import {z} from 'zod';

// Load the local .env (no-op in deployed environments where vars are injected).
// Tests load .env.test themselves in tests/setup.ts before this module is imported.
config({path: path.resolve(__dirname, '../../../.env')});

// Secrets have NO defaults — a missing secret must fail loudly at boot.
// Non-secrets may carry sane defaults.
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),

  // Datastores — connection strings, secret, no defaults.
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),

  // Care validates Identity's RS256 access tokens locally with the PUBLIC key.
  // Stored as a single-line PEM with `\n` escapes; normalized below.
  JWT_ACCESS_PUBLIC_KEY: z.string().min(1),

  // Identity's SERVICE-token RS256 PUBLIC key — used by `requireServiceToken`
  // (lib/service-auth) to verify incoming /internal/* callers. Kept SEPARATE from
  // JWT_ACCESS_PUBLIC_KEY for clean key separation between token audiences (internal
  // module spec §6.2 / open-question #1). Single-line PEM with `\n` escapes; normalized
  // below. Secret, NO default — a missing key must fail loudly at boot (CLAUDE.md §8).
  SERVICE_JWT_PUBLIC_KEY: z.string().min(1),

  // Cross-service (Identity) — service-to-service client credentials.
  IDENTITY_BASE_URL: z.string().url(),
  SERVICE_CLIENT_ID: z.string().min(1),
  SERVICE_CLIENT_SECRET: z.string().min(1),

  // Object storage for presigned file URLs.
  S3_BUCKET: z.string().min(1),
  S3_REGION: z.string().min(1).default('us-east-1'),

  // Cookies.
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  COOKIE_DOMAIN: z.string().optional(),

  // CORS.
  CORS_ORIGINS: z.string().default('http://localhost:3000'),

  // ── OpenAI (Phase-2a LLM; ADR 0010, ai spec §14) ───────────────────────────
  // SECRET — no default. Name matches the operator's existing .env (OPENAI_KEY, not
  // OPENAI_API_KEY). Optional at the schema level and made REQUIRED by the superRefine
  // below whenever AI_ENABLED=true, so a disabled deployment boots without a key while an
  // enabled one can never boot without one (CLAUDE.md §8 "fail loudly at boot").
  OPENAI_KEY: z.string().min(1).optional(),
  OPENAI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  // PINNED dated snapshot (ai spec §14.1). Never a floating alias — a floating model under a
  // versioned prompt makes a quality regression un-attributable.
  OPENAI_MODEL: z.string().min(1).default('gpt-5.4-mini-2026-03-17'),
  OPENAI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().max(4096).default(600),
  OPENAI_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  // Observability ONLY — feeds the estimated-cost log field. NEVER used for enforcement
  // (ADR 0012 enforces TOKENS). Committed values are unverified PLACEHOLDERS (spec §14.2);
  // `0` means "cost estimation off", the safe default.
  OPENAI_PRICE_PER_1M_INPUT: z.coerce.number().nonnegative().default(0),
  OPENAI_PRICE_PER_1M_OUTPUT: z.coerce.number().nonnegative().default(0),

  // ── AI module guards (ai spec §14) ─────────────────────────────────────────
  // Kill switch. Defaults to OFF so no deployment can spend money by accident.
  AI_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  AI_USER_RPM: z.coerce.number().int().positive().default(6),
  AI_IP_RPM: z.coerce.number().int().positive().default(20),
  // Shared by complaint parsing AND the booking agent. Sized for the agent, which reserves a whole
  // worst-case TURN (~41k) up front before reconciling down to the few thousand actually spent — at
  // the old 20k default every agent turn would have been rejected on arrival.
  AI_USER_DAILY_TOKEN_BUDGET: z.coerce.number().int().positive().default(150_000),
  AI_GLOBAL_DAILY_TOKEN_BUDGET: z.coerce.number().int().positive().default(1_000_000),
  AI_RETENTION_DAYS: z.coerce.number().int().positive().max(365).default(30),

  // ── OpenAI embeddings (Phase-2b ICD-10 search; ADR 0013, icd10 spec §14) ───
  // Shares OPENAI_KEY and OPENAI_BASE_URL with the Phase-2a chat model — same account, same
  // provider — but every OTHER knob is separate, because the two calls have completely
  // different shapes, latencies and cost profiles. A shared timeout would tune one badly.
  //
  // PINNED, never a floating alias: re-embedding 98k rows under a silently-changed model would
  // put two incompatible vector spaces in one index, and the resulting ranking damage is
  // invisible — every query still returns ten plausible-looking codes.
  OPENAI_EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-large'),
  // MUST equal the `halfvec(N)` width in 20260731000000_create_icd10_codes.ts. 3-large natively
  // emits 3072 and is Matryoshka-truncated to 1536 via the API's `dimensions` param — which keeps
  // pgvector's plain-`vector` HNSW ceiling (2000) in reach and halves storage again under halfvec.
  // `.max(2000)` is that ceiling, encoded so a future edit cannot quietly exceed it.
  OPENAI_EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().max(2000).default(1536),
  OPENAI_EMBEDDING_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  // Observability ONLY — the estimated-cost log field and the ingest script's summary. NEVER used
  // for enforcement (ADR 0012 enforces TOKENS). `0` means "cost estimation off", the safe default;
  // the real figure is a PLACEHOLDER until an operator sets it, exactly as §14.2 does for chat.
  OPENAI_EMBEDDING_PRICE_PER_1M: z.coerce.number().nonnegative().default(0),

  // ── ICD-10 search guards (icd10 spec §14) ──────────────────────────────────
  // Its OWN kill switch, deliberately independent of AI_ENABLED (ADR 0013): complaint parsing is
  // patient-facing and advisory, code search is doctor-facing and workflow-critical, and an
  // incident in one must not force the other off. Defaults to OFF so no deployment spends by
  // accident — and because with an un-ingested catalog the endpoint has nothing to serve anyway.
  ICD10_SEARCH_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // Higher than AI_USER_RPM (6): a doctor coding a record types several queries in a row, and the
  // exact-code path plus the query cache mean most of them never reach the provider at all.
  ICD10_SEARCH_USER_RPM: z.coerce.number().int().positive().default(30),
  ICD10_SEARCH_IP_RPM: z.coerce.number().int().positive().default(120),
  // A query embedding is ~10-30 tokens, so these budgets are small on purpose: 5k/day is a few
  // hundred uncached searches per doctor, and anything far above that is a script, not a clinician.
  EMBEDDINGS_USER_DAILY_TOKEN_BUDGET: z.coerce.number().int().positive().default(5_000),
  EMBEDDINGS_GLOBAL_DAILY_TOKEN_BUDGET: z.coerce.number().int().positive().default(200_000),
  // Cosine-similarity floor. Below this the "match" is noise: with ~98k codes SOMETHING is always
  // nearest, so without a floor an unrelated query returns ten confident-looking wrong codes —
  // the worst failure mode for a coding aid, because it is indistinguishable from a good result.
  // Returning nothing is the honest answer, and 0.30 is a starting value the eval set will tune.
  ICD10_MIN_SCORE: z.coerce.number().min(0).max(1).default(0.3),
  ICD10_MAX_LIMIT: z.coerce.number().int().positive().max(100).default(25),
  // HNSW is an APPROXIMATE index; pgvector's default ef_search (40) measurably drops correct
  // answers on this corpus — `stroke`'s true nearest neighbour I63.9 was simply never visited.
  // Higher values cost latency roughly linearly while recall saturates. Applied per query with
  // `SET LOCAL`, so it never leaks across pooled connections.
  ICD10_HNSW_EF_SEARCH: z.coerce.number().int().min(1).max(1000).default(200),

  // ── ICD-10 RAG layer (Phase-2c; POST /ai/icd10/ask) ────────────────────────
  // A THIRD kill switch. It is the only ICD-10 surface that spends CHAT tokens — roughly 100x an
  // embedding per call — so it must be switchable without touching search.
  ICD10_ASK_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // How many retrieved codes the model gets to choose from. Too few and the right code is never in
  // the shortlist (retrieval recall@10 is 13/15, so 10 is the honest floor); too many and the
  // prompt grows without helping.
  ICD10_ASK_CANDIDATES: z.coerce.number().int().min(3).max(25).default(10),
  ICD10_ASK_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().max(2000).default(700),
  // Longer than OPENAI_TIMEOUT_MS (10s): this call ships ten candidates and reasons over them.
  // Measured — a real request timed out at 10s and then succeeded in ~18s.
  ICD10_ASK_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  // Lower than search's 30/min: every call reaches the provider (there is no answer cache), so this
  // is the real spend valve.
  ICD10_ASK_USER_RPM: z.coerce.number().int().positive().default(10),
  ICD10_ASK_USER_DAILY_TOKEN_BUDGET: z.coerce.number().int().positive().default(30_000),
  ICD10_ASK_GLOBAL_DAILY_TOKEN_BUDGET: z.coerce.number().int().positive().default(500_000),

  // ── Booking agent (Phase-2d; POST /ai/booking-agent/*) ─────────────────────
  // A FOURTH kill switch, for the same reason as the other three: it is the only surface that runs
  // a MULTI-CALL tool loop, so one turn can cost several times an /ask call.
  //
  // It deliberately has NO budget or RPM vars of its own — it reuses AI_USER_RPM / AI_IP_RPM and
  // the AI_*_DAILY_TOKEN_BUDGET counters through the existing spend guard. One patient-facing AI
  // budget is easier to reason about (and to raise during an incident) than three, and the guard's
  // reserve() already takes a per-call worst case, which is the only thing that actually differs.
  BOOKING_AGENT_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // The loop caps. Bounded on BOTH axes because they fail differently: a model that keeps calling
  // one tool is caught by MAX_TOOL_CALLS, one that alternates narration and calls by
  // MAX_MODEL_CALLS. Without both, a confused model burns the daily budget in a single request.
  BOOKING_AGENT_MAX_MODEL_CALLS: z.coerce.number().int().min(2).max(10).default(4),
  BOOKING_AGENT_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(20).default(8),
  // Per-MODEL-CALL timeout; the whole turn is bounded by this x MAX_MODEL_CALLS in the worst case.
  BOOKING_AGENT_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  BOOKING_AGENT_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().max(4000).default(800),
}).superRefine((v, ctx) => {
  // The ask surface DELEGATES retrieval to the search service, so enabling it alone produces a
  // clean boot and a 100% failure rate (every request 503s on the search kill switch). Fail at
  // boot instead — a misconfiguration that only shows up per-request is the worst kind.
  // The ask path retrieves through search, which clamps its limit to ICD10_MAX_LIMIT. A smaller
  // ceiling would silently shrink the shortlist the model reasons over while the spend guard still
  // charged for the full count.
  if (v.ICD10_ASK_CANDIDATES > v.ICD10_MAX_LIMIT) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['ICD10_ASK_CANDIDATES'],
      message: 'must be <= ICD10_MAX_LIMIT (ask retrieval is clamped by it)',
    });
  }
  if (v.ICD10_ASK_ENABLED === true && v.ICD10_SEARCH_ENABLED !== true) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['ICD10_SEARCH_ENABLED'],
      message: 'must be true when ICD10_ASK_ENABLED=true (ask retrieves through search)',
    });
  }
  // Required-when-enabled: only the SECRET is conditional (both models have pinned defaults).
  // EITHER AI surface being on requires the key — they share one credential, so a deployment that
  // enables only ICD-10 search must still fail loudly at boot without it.
  if (
    (v.AI_ENABLED === true ||
      v.ICD10_SEARCH_ENABLED === true ||
      v.ICD10_ASK_ENABLED === true ||
      v.BOOKING_AGENT_ENABLED === true) &&
    !v.OPENAI_KEY
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['OPENAI_KEY'],
      message:
        'required when AI_ENABLED, ICD10_SEARCH_ENABLED, ICD10_ASK_ENABLED or BOOKING_AGENT_ENABLED is true',
    });
  }
  // The agent's `propose_booking` tool re-validates a slot before it will hand out a proposal, and
  // it does so through the same computation discovery uses. A slot window wider than the model is
  // allowed to request would let a proposal be validated against a range the tool can never show —
  // so the two caps are kept consistent at BOOT rather than discovered per request.
  if (v.BOOKING_AGENT_MAX_TOOL_CALLS < v.BOOKING_AGENT_MAX_MODEL_CALLS) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['BOOKING_AGENT_MAX_TOOL_CALLS'],
      message: 'must be >= BOOKING_AGENT_MAX_MODEL_CALLS (each model call may request a tool)',
    });
  }
});

const result = schema.safeParse(process.env);

if (!result.success) {
  const issues = result.error.issues
    .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('\n');
  // Fail fast and loudly — never log the values, only the offending keys.
  throw new Error(`Invalid environment configuration:\n${issues}`);
}

const parsed = result.data;

export const env = {
  nodeEnv: parsed.NODE_ENV,
  isProduction: parsed.NODE_ENV === 'production',
  port: parsed.PORT,
  databaseUrl: parsed.DATABASE_URL,
  redisUrl: parsed.REDIS_URL,
  jwt: {
    // Restore real newlines so `jsonwebtoken` accepts the PEM.
    accessPublicKey: parsed.JWT_ACCESS_PUBLIC_KEY.replace(/\\n/g, '\n'),
  },
  serviceJwt: {
    // Identity's service-token verification key (internal module). Newlines restored
    // like accessPublicKey so `jsonwebtoken` accepts the PEM.
    publicKey: parsed.SERVICE_JWT_PUBLIC_KEY.replace(/\\n/g, '\n'),
  },
  identity: {
    baseUrl: parsed.IDENTITY_BASE_URL,
    serviceClientId: parsed.SERVICE_CLIENT_ID,
    serviceClientSecret: parsed.SERVICE_CLIENT_SECRET,
  },
  s3: {
    bucket: parsed.S3_BUCKET,
    region: parsed.S3_REGION,
  },
  cookie: {
    secure: parsed.COOKIE_SECURE,
    domain: parsed.COOKIE_DOMAIN || undefined,
  },
  cors: {
    origins: parsed.CORS_ORIGINS.split(',').map((o) => o.trim()),
  },
  // Provider config for lib/llm-client (the ONLY consumer). `key` is '' only in the
  // AI_ENABLED=false case, which AiService short-circuits before the SDK is constructed.
  openai: {
    key: parsed.OPENAI_KEY ?? '',
    baseUrl: parsed.OPENAI_BASE_URL,
    model: parsed.OPENAI_MODEL,
    maxOutputTokens: parsed.OPENAI_MAX_OUTPUT_TOKENS,
    timeoutMs: parsed.OPENAI_TIMEOUT_MS,
    pricePer1mInput: parsed.OPENAI_PRICE_PER_1M_INPUT,
    pricePer1mOutput: parsed.OPENAI_PRICE_PER_1M_OUTPUT,
  },
  // AI module guards (kill switch, admission RPM, daily token budgets, retention).
  ai: {
    enabled: parsed.AI_ENABLED,
    userRpm: parsed.AI_USER_RPM,
    ipRpm: parsed.AI_IP_RPM,
    userDailyTokenBudget: parsed.AI_USER_DAILY_TOKEN_BUDGET,
    globalDailyTokenBudget: parsed.AI_GLOBAL_DAILY_TOKEN_BUDGET,
    retentionDays: parsed.AI_RETENTION_DAYS,
  },
  // Embeddings provider config for lib/llm-client/embeddings.ts (the ONLY consumer). Reuses
  // `openai.key`/`openai.baseUrl` above — one account, one credential — and owns everything else.
  embeddings: {
    model: parsed.OPENAI_EMBEDDING_MODEL,
    dimensions: parsed.OPENAI_EMBEDDING_DIMENSIONS,
    timeoutMs: parsed.OPENAI_EMBEDDING_TIMEOUT_MS,
    pricePer1m: parsed.OPENAI_EMBEDDING_PRICE_PER_1M,
    userDailyTokenBudget: parsed.EMBEDDINGS_USER_DAILY_TOKEN_BUDGET,
    globalDailyTokenBudget: parsed.EMBEDDINGS_GLOBAL_DAILY_TOKEN_BUDGET,
  },
  // ICD-10 search guards (own kill switch, admission RPM, ranking floor, page ceiling).
  icd10: {
    enabled: parsed.ICD10_SEARCH_ENABLED,
    userRpm: parsed.ICD10_SEARCH_USER_RPM,
    ipRpm: parsed.ICD10_SEARCH_IP_RPM,
    minScore: parsed.ICD10_MIN_SCORE,
    maxLimit: parsed.ICD10_MAX_LIMIT,
    hnswEfSearch: parsed.ICD10_HNSW_EF_SEARCH,
    askEnabled: parsed.ICD10_ASK_ENABLED,
    askCandidates: parsed.ICD10_ASK_CANDIDATES,
    askMaxOutputTokens: parsed.ICD10_ASK_MAX_OUTPUT_TOKENS,
    askTimeoutMs: parsed.ICD10_ASK_TIMEOUT_MS,
    askUserRpm: parsed.ICD10_ASK_USER_RPM,
    askUserDailyTokenBudget: parsed.ICD10_ASK_USER_DAILY_TOKEN_BUDGET,
    askGlobalDailyTokenBudget: parsed.ICD10_ASK_GLOBAL_DAILY_TOKEN_BUDGET,
  },
  // Booking-agent guards. Kill switch + loop caps only — rate limits and token budgets are the
  // `ai` ones above, reused deliberately (see the schema comment).
  bookingAgent: {
    enabled: parsed.BOOKING_AGENT_ENABLED,
    maxModelCalls: parsed.BOOKING_AGENT_MAX_MODEL_CALLS,
    maxToolCalls: parsed.BOOKING_AGENT_MAX_TOOL_CALLS,
    timeoutMs: parsed.BOOKING_AGENT_TIMEOUT_MS,
    maxOutputTokens: parsed.BOOKING_AGENT_MAX_OUTPUT_TOKENS,
  },
} as const;
