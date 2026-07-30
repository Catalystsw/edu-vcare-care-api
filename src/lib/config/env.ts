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
  AI_USER_DAILY_TOKEN_BUDGET: z.coerce.number().int().positive().default(20_000),
  AI_GLOBAL_DAILY_TOKEN_BUDGET: z.coerce.number().int().positive().default(1_000_000),
  AI_RETENTION_DAYS: z.coerce.number().int().positive().max(365).default(30),
}).superRefine((v, ctx) => {
  // Required-when-enabled: only the SECRET is conditional (the model has a pinned default).
  if (v.AI_ENABLED === true && !v.OPENAI_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['OPENAI_KEY'],
      message: 'required when AI_ENABLED=true',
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
} as const;
