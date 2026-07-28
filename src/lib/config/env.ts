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
} as const;
