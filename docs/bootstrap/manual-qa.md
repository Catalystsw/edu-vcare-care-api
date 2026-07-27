---
title: Bootstrap (service scaffold) — Manual QA
owner: care-team
service: care-service
module: bootstrap
status: complete
diataxis: how-to
last_verified: 2026-07-23
tags: [module, bootstrap, qa, verification]
related: [spec, tasks, brainstorm]
---

# Bootstrap — Manual QA / Verification

Recorded evidence for the scaffold. Reproduce from the repo root.

## Automated checks (run 2026-07-23)
| Check | Command | Result |
|---|---|---|
| Dependency install | `npm install` | ✅ lockfile generated |
| Type safety | `npm run typecheck` | ✅ pass (no errors) |
| Build | `npm run build` | ✅ `dist/` emitted |
| Unit tests | `npm test` | ✅ 2 suites, **12 tests pass** (pkg/time, lib/response) |
| Lint | `npm run lint` | ✅ exit 0, no errors |
| Migration (during scaffold) | `npm run migrate` | ✅ `pgcrypto` + `btree_gist` enabled |

## Not executed (requires live infra)
`npm run test:integration` (the `/api/health` supertest via jest global-setup/teardown) needs Postgres +
Redis and a valid `.env.test`:
```bash
docker compose up -d postgres redis
cp .env.test.example .env.test    # ensure DATABASE_URL/REDIS_URL point at the compose services
npm run migrate
npm run test:integration
```
Expected: `GET /api/health` → `200 {"status":"ok","dependencies":{...}}`.

## Manual smoke (once .env + infra are up)
```bash
docker compose up -d postgres redis
npm run migrate
npm run dev
curl -i http://localhost:3000/api/health      # → 200 {"status":"ok",...}
```

## Notes / follow-ups
- Care has no `service-auth` module — it is a **client** of Identity via `lib/identity-client`.
- Identity reachability in `/api/health` is **non-fatal** (hydration degrades; booking must not break).
- No business endpoints yet — added per module (`/construct-spec` → `/develop`), wired at `src/routes.ts`.
