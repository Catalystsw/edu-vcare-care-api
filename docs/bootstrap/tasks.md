---
title: Bootstrap (service scaffold) — Tasks
owner: care-team
service: care-service
module: bootstrap
status: complete
diataxis: how-to
last_verified: 2026-07-23
tags: [module, bootstrap, tasks]
related: [spec, brainstorm, manual-qa]
---

# Bootstrap — Tasks

Status: `[ ]` todo · `[~]` in progress · `[x]` done. All complete and verified (see manual-qa.md).

## Root config
- [x] `package.json`, `tsconfig.json`, `.gitignore`, `.dockerignore`
- [x] `.env.example`, `.env.test`, `.env.test.example`
- [x] `eslint.config.js`, `.prettierrc`, `README.md`

## src/lib (infra)
- [x] `config/env.ts` (zod, no-default secrets)
- [x] `logger/logger.ts`
- [x] `error/AppError.ts` + `errorHandler.ts`
- [x] `http/response.ts` + `http/pagination/cursor-pagination.ts` + `parse-query.ts`
- [x] `knex/knex.ts` + `knexfile.ts`
- [x] `redis/redis.ts`
- [x] `correlation/correlationId.ts`
- [x] `validation/validate.ts`
- [x] `idempotency/idempotency.ts` (+ `types.ts`)
- [x] `auth/authenticate.ts` + `restrict-to.ts` + `errors.ts` (+ `types.ts`) — verify-only, no RBAC
- [x] `di/tokens.ts` + `di/container.ts`
- [x] `cache/init.ts`
- [x] `identity-client/identity-client.ts` (+ `types.ts`) — resilient client scaffold
- [x] `types/express.d.ts` (+ `types.ts`)
- [x] `utils/cookie.ts`

## src/pkg (framework-free)
- [x] `cache/cache.interface.ts` + `cache/redis.ts`
- [x] `utils/time.ts`

## Bootstrap + health
- [x] `app.ts`, `server.ts`, `routes.ts`
- [x] `app/health/health.routes.ts`

## Migrations + tests
- [x] `migrations/20260723000000_enable_extensions.ts` (pgcrypto + btree_gist)
- [x] `tests/setup.ts`, `tests/helpers/db.ts`
- [x] `tests/unit/pkg/time.test.ts`, `tests/unit/lib/response.test.ts`
- [x] `tests/integration/health.integration.test.ts` + `global-setup.ts` + `global-teardown.ts`
- [x] `jest.config.js` + `jest.integration.config.js`

## Infra
- [x] `Dockerfile` (multi-stage), `docker-compose.yml` (postgres:16 + redis:7 + app)
- [x] `.github/workflows/ci.yml`

## Verify
- [x] `npm install` (lockfile generated)
- [x] `npm run typecheck` — pass
- [x] `npm run build` — `dist/` emitted
- [x] `npm test` — 12 unit tests pass
- [x] `npm run lint` — clean
- [ ] `npm run test:integration` — **needs live Postgres+Redis**; ready, not executed in this pass

## Docs
- [x] `docs/quickstart.md` updated (runnable skeleton)
- [x] `docs/bootstrap/` (this module: brainstorm, spec, tasks, manual-qa)
- [x] `docs/INDEX.md` row added
