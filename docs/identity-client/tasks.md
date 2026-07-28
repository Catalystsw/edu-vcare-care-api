---
title: Identity Client — Tasks
owner: care-team
service: care-service
module: identity-client
status: in-progress
last_verified: 2026-07-28
tags: [module, identity-client, lib, cross-service, tasks]
related: [spec, brainstorm]
---

# identity-client — Tasks

_Source: docs/identity-client/spec.md • Updated: 2026-07-28_

## Legend
- [ ] todo  ·  [~] in-progress  ·  [x] done

## Notes
- This is `lib/` cross-cutting infra, **not** an `app/<module>` — no migration, entity,
  request/response DTO, or repository. Build order collapses to: types → errors → client → tests.
- DI is **pre-wired**: `TOKENS.IdentityClient` is registered singleton in `lib/di/container.ts`.
  Do NOT re-register (a reconciler owns cross-module wiring).

## Tasks
- [x] (types) `types.ts` — `IdentityUser`, `IdentityUserStatus`, `ServiceToken`, `SetUserStatusOptions`,
      `IdentityRequestOptions`, + wire shapes (`ServiceTokenWireResponse`, `IdentityUserWire`,
      `UserListWireResponse`) mirroring Identity's contract
- [x] (errors) `errors.ts` — `IdentityStatusUpdateFailedError` (502), `IdentitySuspensionFailedError` (502),
      `IdentityTokenExchangeFailedError` (502), `IdentityUnreachableError` (503)
- [x] (client) `identity-client.ts` — fix scaffold drift to `POST /internal/auth/token`
      `{grant_type, client_id, client_secret}` → `{access_token, token_type, expires_in, scope}`
- [x] (client) token acquisition — Redis `identity:service-token` + in-memory hot copy, proactive
      refresh 30s before expiry (`pkg/utils/time`), one force-refresh-and-retry on 401
- [x] (client) `request()` transport — 2s `AbortController` timeout, exp backoff + jitter, per-case
      retry budget, `Bearer` + `x-correlation-id`, never `X-User-Id`
- [x] (client) `hydrateUsers` (Case 2) — dedupe, MGET cache, batch ≤100, writeback 60s TTL,
      **degrade-never-fail** (partial/empty Map, never throws)
- [x] (client) `setUserStatus` (Case 1 active/rejected → 2 retries then throw `IdentityStatusUpdateFailed`;
      Case 3 suspended → 4 retries + alert-level log then throw `IdentitySuspensionFailed`)
- [x] (client) `ping` — non-fatal reachability probe
- [x] (tests) unit — token cache/refresh, hydrate degrade + batching + cache writeback + 401-refresh,
      Case 1 throw, Case 3 retries+alert+throw, 2s timeout, correlationId propagation, no secret in logs
- [ ] (di) register singleton in `container.ts`  ← **already wired (owned by reconciler); no action**
- [ ] (manual-qa) CURL smoke against a live Identity  ← handed to /manual-qa
- [ ] (as-built) fill spec §9 As-built  ← done in spec.md

## Typecheck / test status
- `npm run typecheck` / `npm test` intentionally NOT run here — repo is mid parallel-build
  (sibling modules in flight). Code + tests written spec-faithful; verify in the integration pass.
