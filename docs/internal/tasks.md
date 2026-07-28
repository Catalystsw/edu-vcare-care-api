---
title: "Internal module — Tasks"
owner: care-team
service: care-service
module: internal
status: in-progress
last_verified: 2026-07-29
tags: [module, internal, service-token, s2s, tasks]
related:
  - spec
  - brainstorm
  - ../../contracts/openapi.yaml
---

# internal — Tasks

_Source: docs/internal/spec.md • Updated: 2026-07-28_

## Legend
- [ ] todo · [~] in-progress · [x] done

## Tasks
- [x] (env) `SERVICE_JWT_PUBLIC_KEY` in `lib/config/env.ts` → `env.serviceJwt.publicKey` (zod, no default, `\n`-normalized)
- [x] (guard) `lib/service-auth/` — `requireServiceToken` + `types.ts` (ServiceTokenClaims/ServiceCaller + Request augmentation) + `errors.ts` (InvalidServiceTokenError)
- [x] (no migration/entity/repository) — module owns no table; reads via doctors + specialties services
- [x] (response-dto) `InternalDoctorSummaryResponseDto` (static `from(profile, specialtyNames)`, non-clinical key-set)
- [x] (types) `internal/types.ts` — `DoctorSummaryView`
- [x] (service) `InternalService` (composes DoctorsService.getProfileByUserId + SpecialtiesService.listByDoctorId)
- [x] (controller) `InternalController` (path-param subject, 404 on malformed id)
- [x] (tokens) `internal/tokens.ts` — INTERNAL_TOKENS symbols
- [x] (register) `registerInternal(container)` — deferred DI wiring
- [x] (routes) `internalRoutes` — `GET /doctors/:userId/summary` behind `requireServiceToken`, lazy resolve
- [ ] (mount) mount `internalRoutes` at `/internal` OUTSIDE `/api` in `src/routes.ts` ← central reconciler (NOT edited here per scope)
- [x] (test-infra) `tests/setup.ts` service keypair + `SERVICE_JWT_PUBLIC_KEY`/`TEST_SERVICE_JWT_PRIVATE_KEY`; `tests/helpers/service-token.ts`
- [x] (tests-unit) guard (rules 1–2), service (rules 3,5,6,7), controller (rules 3,4,5,6) — 20 tests, all green
- [x] (tests-integration) `tests/integration/internal.integration.test.ts` (user token → 401, service token → 200/404) — runnable once DB/Redis up
- [ ] (manual-qa) CURL smoke ← /manual-qa (needs the reconciler mount + a running stack)

## Notes / open questions (from spec §8)
- Scope value (`care:doctors:read`?) is owned by Identity — captured for audit, NOT hard-gated yet (see `require-service-token.ts` step 4). Pin once Identity's service-token contract is confirmed.
- Env decision: assumes a SEPARATE `SERVICE_JWT_PUBLIC_KEY` (not reusing `JWT_ACCESS_PUBLIC_KEY`). If Identity signs both audiences with one key, collapse to the access key and drop the new var.
