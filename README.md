# vcare-care-api — Care Service

> [!IMPORTANT]
> **Educational project — not for production or commercial use.** This repository is teaching and
> demo material for Catalyst's *AI for Backend* course. It has not been fully audited and comes with
> no warranty. See [DISCLAIMER.md](./DISCLAIMER.md) and the [license](./LICENSE.md)
> (PolyForm Noncommercial 1.0.0).

The **Care Service** of the Virtual Care Platform: the medical marketplace
(doctor profiles, schedules, consultations, medical records, help content). A
standalone microservice with its own database. It validates Identity's user
JWTs locally with a shared RS256 public key and consumes Identity's
`/internal/*` API over a short-lived service token — it never reads Identity's
database. See [`CLAUDE.md`](./CLAUDE.md) for the binding engineering rules and
[`docs/INDEX.md`](./docs/INDEX.md) to navigate the docs.

> This repo is currently the **infrastructure scaffold** — cross-cutting
> libraries, the app skeleton, and `/api/health`. Business modules are built by
> the workflow (`/develop`) on top of this base.

## Stack

Node.js + TypeScript (strict) · Express v5 · Knex + `pg` (query builder / raw
SQL, no ORM) · ioredis · tsyringe DI · class-validator DTOs + zod (env) ·
Jest + supertest. Postgres needs the **`btree_gist`** and **`pgcrypto`**
extensions (enabled by the first migration).

## Prerequisites

- Node.js 20 or 22
- Docker (for local Postgres 16 + Redis 7), or your own instances

## Run locally

```bash
# 1. Install deps
npm install

# 2. Start datastores (Postgres 16 + Redis 7)
docker compose up -d postgres redis

# 3. Configure env
cp .env.example .env
#   then edit .env — set DATABASE_URL, REDIS_URL, JWT_ACCESS_PUBLIC_KEY,
#   IDENTITY_BASE_URL, SERVICE_CLIENT_ID/SECRET, S3_BUCKET/REGION.

# 4. Apply migrations (enables extensions; creates schema as modules land)
npm run migrate

# 5. Start the dev server (watch mode)
npm run dev
```

Health check once Postgres + Redis are up:

```bash
curl http://localhost:3000/api/health   # → 200 {"status":"ok"}
```

### Whole stack in Docker

```bash
docker compose up --build   # app + postgres + redis, migrations run on boot
```

## Tests

```bash
npm test                 # unit tests — fast, no live infra required
npm run test:integration # integration — real app + real Postgres/Redis
```

The integration suite needs the datastores running and a `.env.test`
(`cp .env.test.example .env.test`); it migrates the test DB automatically.

## Useful scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Start with `tsx watch` |
| `npm run build` | Compile TypeScript → `dist/` |
| `npm start` | Run the compiled server |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm run format` | Prettier write |
| `npm run migrate` | Apply pending migrations |
| `npm run migrate:make <name>` | Scaffold a new raw-SQL migration |

## Layout

```
src/
  app.ts server.ts routes.ts
  app/health/           # /api/health (DB + Redis)
  lib/                  # env, logger, error, http, knex, redis, correlation,
                        # validation, idempotency, auth, di, identity-client
  pkg/                  # framework-free utilities (cache, time)
  migrations/           # raw-SQL knex migrations
tests/ unit/ integration/ helpers/
```
