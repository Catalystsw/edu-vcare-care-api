---
title: Bootstrap (service scaffold) — Brainstorm
owner: care-team
service: care-service
module: bootstrap
status: complete
diataxis: explanation
last_verified: 2026-07-23
tags: [module, bootstrap, scaffold, infrastructure]
related: [spec, tasks, manual-qa]
---

# Bootstrap — Brainstorm / Story

## The story
> As the Care team, before we can build any business module (doctors, scheduling, consultations,
> records) we need the **application skeleton and cross-cutting infrastructure**: config/env, DI,
> DB + Redis connections, logging, error handling, response/pagination helpers, idempotency,
> correlation, validation, the auth middleware, the resilient Identity client, the app/server/routes
> bootstrap, a health endpoint, migrations harness (with `btree_gist`), docker, CI, and the testing
> environment — so every subsequent module plugs into a consistent, tested foundation.

Cross-cutting infra module (not a domain bounded context). Service-altitude — scoped to Care's own
internals; platform deployment/capacity conventions live in the hub.

## Intent & scope
- **In:** `src/lib/*`, `src/pkg/*`, `src/app.ts`/`server.ts`/`routes.ts`, `src/app/health`, initial
  migration (`btree_gist` + `pgcrypto`), `tests/*` + jest configs + `.env.test`, `Dockerfile` +
  `docker-compose.yml`, GitHub Actions CI, eslint/prettier, README.
- **Out:** every business module (doctors, schedule, consultations, records, internal) — those follow
  via `/construct-spec` + `/develop`, plugging into `src/routes.ts` and the DI container.

## Decisions taken (with rationale)
1. **Structure mirrors `quickbite-core-service`** (reference), which encodes the CLAUDE.md
   `app/lib/pkg` architecture. CLAUDE.md wins on any conflict.
2. **Simple role guard, NOT dynamic RBAC.** `authenticate` + `restrictTo(...roles)`; ownership resolved
   server-side in services. The reference's permission-cache RBAC was intentionally not ported.
3. **RS256 verify-only.** Care validates Identity-issued access tokens **locally** with Identity's
   public key and never signs (hub ADR 0007).
4. **Resilient Identity client scaffolded** (`lib/identity-client`): obtains a service token via
   client-credentials, caches it until near expiry, 2s timeout + retry/backoff, correlationId
   propagation — the plumbing for the three integration cases (no business calls yet).
5. **`btree_gist` enabled in the first migration** — required for the consultations overlap exclusion
   constraint (ADR 0002).
6. **Run mode: autonomous; scope: infra-only** (confirmed with the user).

## Open questions
None outstanding. Business-module design is captured in `docs/system-design.md` + `architecture/*` +
`contracts/openapi.yaml`.

## Process note (transparency)
Built by a background agent that completed the scaffold (deps installed, migration ran) before hitting a
stream-watchdog stall on the final integration test; verified independently afterward
([manual-qa.md](./manual-qa.md)).
