---
title: Bootstrap (service scaffold) — Spec
owner: care-team
service: care-service
module: bootstrap
status: implemented
diataxis: reference
last_verified: 2026-07-23
tags: [module, bootstrap, scaffold, spec]
related: [brainstorm, tasks, manual-qa]
---

# Bootstrap — Spec

Infrastructure/skeleton for the Care service. No business logic; every item is cross-cutting and reused
by future modules.

## Conventions (binding — CLAUDE.md)
TypeScript strict · Express v5 · Knex + pg (query builder/raw SQL only, no ORM) · ioredis · tsyringe DI
with `Symbol.for()` tokens · class-validator DTOs + zod for env only · custom structured-JSON Logger ·
cursor pagination · Redis-backed idempotency · one error envelope · correlation-id propagation ·
`btree_gist` required (overlap exclusion) · secrets zod-validated with no defaults · inline types live in
`types.ts` (§6).

## Component inventory (as-built)
### `src/lib/` (app-aware infra)
| File | Responsibility |
|---|---|
| `config/env.ts` | zod-validated env → typed `env`; secrets no-default; PEM `\n` un-escaping. |
| `logger/logger.ts` | structured-JSON `Logger`. |
| `error/AppError.ts` + `error/errorHandler.ts` | `AppError` + terminal envelope middleware. |
| `http/response.ts` + `http/pagination/*` | `sendSuccess`/`sendPaginated`; cursor pagination + query parse. |
| `knex/knex.ts` + `knexfile.ts` | shared `db` + `pingDB`; migrations dir resolution. |
| `redis/redis.ts` | shared ioredis client + `pingRedis`. |
| `correlation/correlationId.ts` | `req.correlationId` + `X-CorrelationId`. |
| `validation/validate.ts` | `validateBody(Dto, body)`. |
| `idempotency/idempotency.ts` (+ `types.ts`) | `idempotency({strict})` — 24h Redis cache; degrades gracefully. |
| `auth/authenticate.ts` + `restrict-to.ts` + `errors.ts` (+ `types.ts`) | RS256 **verify-only** → `req.user`; `restrictTo(...roles)` allow-list. **No dynamic RBAC.** |
| `di/tokens.ts` + `di/container.ts` | tokens + `registerContainer()`. |
| `cache/init.ts` | wires the `CacheProvider` from the shared redis client. |
| `identity-client/identity-client.ts` (+ `types.ts`) | resilient cross-service client: client-credentials service-token fetch + cache, 2s timeout, retry/backoff, correlationId propagation. |
| `types/express.d.ts` (+ `types.ts`) | `Request` augmentation (correlationId, user). |
| `utils/cookie.ts` | cookie helpers. |

### `src/pkg/` (framework-free)
`cache/cache.interface.ts` + `cache/redis.ts` (`RedisCache`, injected client) · `utils/time.ts`
(`toMs`, `addTime`, `nowSec`, `isPast`).

### Bootstrap + health
`src/app.ts` (helmet, cors, cookie-parser, json, correlationId, `/api` routes, errorHandler LAST) ·
`src/server.ts` (reflect-metadata, DI, connect, graceful shutdown) · `src/routes.ts` ·
`src/app/health/health.routes.ts` (`GET /api/health` → DB+Redis fatal, Identity reachability optional).

### Migrations, tests, infra
`src/migrations/<ts>_enable_extensions.ts` (raw SQL `pgcrypto` **and** `btree_gist`) · `tests/setup.ts`
(no infra mocks) · `tests/helpers/db.ts` · `tests/unit/*` · `tests/integration/health.integration.test.ts`
+ `global-setup.ts`/`global-teardown.ts` · `jest.config.js` + `jest.integration.config.js` · multi-stage
`Dockerfile` · `docker-compose.yml` (pg16 + redis7 + app) · `.github/workflows/ci.yml` · `eslint.config.js`
+ `.prettierrc` · `README.md`.

## Env schema (care)
`NODE_ENV`, `PORT`, `DATABASE_URL`*, `REDIS_URL`*, `JWT_ACCESS_PUBLIC_KEY`* (verify-only),
`IDENTITY_BASE_URL`, `SERVICE_CLIENT_ID`*, `SERVICE_CLIENT_SECRET`*, `S3_BUCKET`, `S3_REGION`,
`COOKIE_SECURE`, `COOKIE_DOMAIN`, `CORS_ORIGINS`. (`*` = no default.)

## Acceptance criteria
- `npm run typecheck` passes; `npm run build` emits `dist/`; `npm test` (unit) green; `npm run lint` clean.
- `GET /api/health` returns 200/503 (DB+Redis fatal, Identity non-fatal).
- Migration enables `btree_gist` + `pgcrypto`. No business modules. No dynamic RBAC.

## As-built notes
Matches this spec. Care has **no** `service-auth` (it does not issue tokens — it is a client via
`identity-client`). Inline types placed in `types.ts` per §6. Integration test uses a jest
global-setup/teardown and requires live DB/Redis.
