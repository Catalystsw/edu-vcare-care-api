// Runs once per test worker BEFORE any source module is imported (jest
// `setupFiles`). Registers reflect-metadata for tsyringe, then provisions the
// test env so lib/config/env can parse process.env WITHOUT a .env.test on disk
// (CI, fresh clone). NO infra mocks here (CLAUDE.md §12) — mocks live only in
// individual unit tests.
import 'reflect-metadata';
import {generateKeyPairSync} from 'crypto';
import {config} from 'dotenv';
import path from 'path';

process.env.DOTENV_CONFIG_QUIET = 'true';
// Local override for infra vars (DATABASE_URL/REDIS_URL). Does not override already-set vars.
config({path: path.resolve(__dirname, '../.env.test')});

// A throwaway RS256 keypair generated per worker. Care VERIFIES user tokens with the
// public key in env; tests SIGN with the matching private key (exposed as
// TEST_JWT_PRIVATE_KEY, used by tests/helpers/auth-token.ts). We set the public key
// UNCONDITIONALLY so it always matches the private key the helper signs with.
const {publicKey, privateKey} = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: {type: 'spki', format: 'pem'},
  privateKeyEncoding: {type: 'pkcs8', format: 'pem'},
});
process.env.JWT_ACCESS_PUBLIC_KEY = publicKey;
process.env.TEST_JWT_PRIVATE_KEY = privateKey;

// A SECOND throwaway RS256 keypair for SERVICE tokens (the /internal S2S surface). Care
// VERIFIES incoming service tokens with SERVICE_JWT_PUBLIC_KEY; tests SIGN with the matching
// private key (exposed as TEST_SERVICE_JWT_PRIVATE_KEY, used by tests/helpers/service-token.ts).
// Kept distinct from the access keypair so a user (access) token can never satisfy the service
// guard on signature alone — mirroring Identity's clean key separation (internal spec §6.2).
// Set the public key UNCONDITIONALLY so it always matches the private key the helper signs with.
const service = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: {type: 'spki', format: 'pem'},
  privateKeyEncoding: {type: 'pkcs8', format: 'pem'},
});
process.env.SERVICE_JWT_PUBLIC_KEY = service.publicKey;
process.env.TEST_SERVICE_JWT_PRIVATE_KEY = service.privateKey;

const defaults: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '3001',
  DATABASE_URL: 'postgres://postgres:postgres@localhost:5432/care_test',
  REDIS_URL: 'redis://localhost:6379',
  IDENTITY_BASE_URL: 'https://identity.test.internal',
  SERVICE_CLIENT_ID: 'care-service-test',
  SERVICE_CLIENT_SECRET: 'test-service-secret',
  S3_BUCKET: 'care-test-bucket',
  S3_REGION: 'us-east-1',
  COOKIE_SECURE: 'false',
  CORS_ORIGINS: 'http://localhost:3000',
  // AI (Phase-2a). OPENAI_KEY becomes REQUIRED as soon as a suite sets AI_ENABLED=true, so a
  // dummy is provisioned here for every worker — an obviously-fake value that could never be a
  // real credential. NO test may ever spend a real token (ai spec §16.2), which is why the base
  // URL also defaults to loopback: even a misconfigured suite cannot reach api.openai.com.
  OPENAI_KEY: 'sk-test-not-a-real-key',
  OPENAI_BASE_URL: 'http://127.0.0.1:4010/v1',
};
for (const [key, value] of Object.entries(defaults)) {
  if (!process.env[key]) {
    process.env[key] = value;
  }
}
