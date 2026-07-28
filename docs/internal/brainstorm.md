---
title: "Internal module — Brainstorm (S2S doctor-summary surface)"
owner: care-team
service: care-service
module: internal
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [module, internal, service-token, s2s, cross-service, brainstorm]
related:
  - spec
  - ../prd/phase-1
  - ../architecture/integration-and-resilience
  - ../architecture/security-and-privacy
  - ../../contracts/openapi.yaml
---

# Internal — Brainstorm (US5)

## Intent
Care **exposes** exactly one service-to-service endpoint — `GET /internal/doctors/{userId}/summary` —
so Identity/admin tooling can read a **non-clinical** doctor summary keyed by the Identity numeric
`user_id`. This is the *inverse* of the `identity-client` seam: there Care is the **caller** obtaining a
service token from Identity; here Care is the **callee** that must **verify** an incoming service token.

## Scope
- A `requireServiceToken` guard in `lib/service-auth/` that verifies RS256 service tokens issued by
  Identity (the S2S authority) with Identity's **service public key**, requires the `type:'service'`
  marker, and **rejects user tokens**. `/internal/*` is network-isolated (never public-internet reachable).
- An `internal` module (`service`, `controller`, `routes`, `dto`, `errors`, `types`) that composes the
  existing `doctors` (and `specialties`) services to build the summary. **No new table, entity, or
  repository** — it reads only what `doctors`/`specialties` already own, through their services.
- Returns `InternalDoctorSummary` (contract): `userId, doctorId, headline, verificationStatus,
  isAcceptingPatients, specialties[], consultationFee, currency`. **No clinical data ever.**
- `404` when no `doctor_profile` exists for that `user_id` (reuses `DoctorProfileNotFound`).

## Key decisions / open threads
- **Env addition required.** Care today holds `JWT_ACCESS_PUBLIC_KEY` (verifies *user* tokens) and
  `SERVICE_CLIENT_ID/SECRET` (to *obtain* service tokens). It has **no key to verify an *incoming*
  service token**. Add `SERVICE_JWT_PUBLIC_KEY` to `lib/config/env.ts` (zod, RS256 PEM, **no default**).
  Flagged in the spec — a human/hub must confirm whether Identity signs service tokens with a **separate**
  key (→ new var) or reuses the access key (→ reuse `JWT_ACCESS_PUBLIC_KEY`).
- The exact service-token claim shape (`type`, `scope`, `client_id`, `aud`) is owned by Identity; the
  Care contract does not define it. Confirm claim names + required scope value against the hub / Identity.
- The summary intentionally carries **commercial** fields (`consultationFee`, `currency`) — these are
  non-clinical and contract-defined; the module never touches `consultations`, `medical_records`, or notes.

## Not building (US5 boundary)
Anything clinical over `/internal/*`; a second internal endpoint; the outbound `identity-client` flow
(already scaffolded, US2); rate limiting on `/internal/*` (network isolation is the control).
