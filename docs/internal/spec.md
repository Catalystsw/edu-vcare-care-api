---
title: "Internal module — Spec (S2S doctor-summary surface)"
owner: care-team
service: care-service
module: internal
status: approved
diataxis: reference
last_verified: 2026-07-29
tags: [module, internal, service-token, s2s, cross-service, security, spec]
related:
  - brainstorm
  - ../prd/phase-1
  - ../architecture/integration-and-resilience
  - ../architecture/security-and-privacy
  - ../doctors/spec
  - ../../contracts/openapi.yaml
---

# Internal — Spec (service-token S2S surface · US5)

> **Contract is the source of truth.** This spec mirrors the `internal` tag of
> [`contracts/openapi.yaml`](../../contracts/openapi.yaml) (`GET /internal/doctors/{userId}/summary`,
> `InternalDoctorSummary`, `bearerAuth`); on any divergence the contract wins and the gap is recorded
> under [Open questions](#8-open-questions).
> **Platform-altitude context** (the service-token flow, the three integration cases and their failure
> policies) lives in the **hub** and in [`integration-and-resilience.md`](../architecture/integration-and-resilience.md);
> this spec is **scoped** to the single endpoint Care *exposes* and the guard that protects it.

---

## 1. Overview

The `internal` module owns Care's **only outward service-to-service surface**: one endpoint that returns a
**non-clinical** doctor summary keyed by the Identity numeric `user_id`, for Identity/admin tooling. It is
the **callee** side of the S2S boundary — the inverse of `lib/identity-client`, where Care is the *caller*
obtaining a token. Here Care must **verify** an incoming service token minted by Identity (the S2S
authority) with Identity's **service public key**.

**Owns:** no tables, no entity, no repository. The module is a thin composition layer over the existing
`doctors` and `specialties` **services** (cross-module calls go through services, never another module's
repository — CLAUDE.md §3). It introduces one reusable middleware, `requireServiceToken`, in
`lib/service-auth/`.

**Key principles**
- **Service tokens only; user tokens rejected.** `/internal/*` accepts *only* a scoped bearer service
  token in the `Authorization` header and **rejects any user token**. User tokens arrive as an httpOnly
  cookie (`access_token`) and carry `role`/`status`; service tokens are RS256 JWTs carrying
  `type:'service'`. The guard verifies the signature *and* requires the `type:'service'` marker
  (CLAUDE.md §14, `cross-service-integration` skill).
- **Network-isolated.** `/internal/*` is mounted *outside* `/api` and is unreachable from the public
  internet (contract preamble; [security-and-privacy.md §3](../architecture/security-and-privacy.md)).
  Network isolation is the primary control; the guard is defense-in-depth.
- **Non-clinical only.** The summary exposes profile status + specialties + the commercial
  fee/currency — **never** consultations, records, notes, or any clinical field. The module never reads a
  clinical table.
- **Never trust a caller-supplied identity.** The `{userId}` path param is the *subject being looked up*,
  not an authorization input; the *caller* is the verified service token, never an `X-User-Id` header
  (CLAUDE.md §14, [security-and-privacy.md §2](../architecture/security-and-privacy.md)).
- **Keyed by Identity's numeric `user_id`.** External *public* resources use `public_id` (UUID), but the
  S2S contract addresses a doctor by the Identity **numeric** user id (`int64`) that Care stores on
  `doctor_profiles.user_id` — consistent with `lib/auth/authenticate.ts` (decision #1).

**Dependencies**
- `doctors` service (US1) — loads a `doctor_profiles` row by `user_id` (a `findByUserId`-style read,
  soft-delete aware). If absent → `DoctorProfileNotFound` (404).
- `specialties` service (US1) — resolves specialty display names for the profile.
- `lib/service-auth` (**new**, this module) — `requireServiceToken` guard.
- `lib/config/env` — **new** `SERVICE_JWT_PUBLIC_KEY` (see §6, [Open questions](#8-open-questions)).
- `lib/error`, `lib/http` (`sendSuccess`), `lib/di` (in place).

---

## 2. Database schema

**None.** This module adds no migration, table, entity, or repository. It reads existing tables only
through the `doctors` and `specialties` services. The `doctor_profiles` shape it depends on
(`user_id BIGINT`, `verification_status`, `is_accepting_patients`, `consultation_fee INT`, `currency`,
`public_id`, soft-delete) is defined in [`doctors/spec.md §2`](../doctors/spec.md) and is authoritative
there. The read must be **index-backed** by `uq_doctor_profiles_user_id`
(`(user_id) WHERE deleted_at IS NULL`) — a single point lookup, no N+1.

---

## 3. API contract

`/internal/*` is mounted **outside** `/api` and is network-isolated. The one endpoint takes **no user
JWT / no cookie**, is **not idempotent** (a read), and is **not paginated** (single resource). Controller
returns a DTO, never an entity. Envelope per CLAUDE.md §16.

| # | Method | Path | Auth | Idempotency | Body | Success | Response DTO |
|---|---|---|---|---|---|---|---|
| 1 | GET | `/internal/doctors/{userId}/summary` | **service token** (`requireServiceToken`) | — (read) | — | `200` | `InternalDoctorSummaryResponseDto` |

**Path param** — `userId: integer (int64)` — the Identity numeric user id. Non-integer / ≤ 0 → `404`
(no such doctor; the module does not distinguish malformed-id from missing to avoid enumeration).

### 3.1 Response DTO

`InternalDoctorSummaryDto` (`InternalDoctorSummaryResponseDto.data`; static `from(profile, specialtyNames)`)
— mirrors the contract's `InternalDoctorSummary` **exactly**:

```
{ userId: int64,                    // doctor_profiles.user_id (Identity numeric id)
  doctorId: uuid,                   // doctor_profiles.public_id
  headline: string,
  verificationStatus: VerificationStatus,   // pending|under_review|verified|rejected|suspended
  isAcceptingPatients: boolean,
  specialties: string[],            // specialty display names
  consultationFee: int,             // minor units (commercial, non-clinical)
  currency: string }                // ISO 4217
```

Wrapped in `{ success:true, data }` via `sendSuccess`. **No clinical field is present or derivable** —
the DTO's `from()` accepts only a `doctor_profiles` projection plus specialty names.

### 3.2 Status & error codes

| Endpoint | Codes |
|---|---|
| GET `/internal/doctors/{userId}/summary` | `200` · `401 InvalidServiceToken` (missing/invalid/expired token, or a user token presented) · `404 DoctorProfileNotFound` |

The contract lists `401` and `404` (`#/components/responses/NotFound`) for this operation; both map to the
stable `AppError` names above via the shared envelope.

---

## 4. Business rules (unit-test each)

1. **A user token is rejected → `401`.** A token that verifies but lacks `type:'service'` (i.e. an
   Identity *user* access token, which carries `role`/`status`) is refused with
   `401 InvalidServiceToken`. A user token in the `access_token` cookie is ignored entirely (the guard
   reads only the `Authorization: Bearer` header).
2. **A missing or invalid service token → `401`.** No `Authorization` header, a malformed header, an
   expired token, a bad signature, or a wrong algorithm all yield `401 InvalidServiceToken`. The guard
   verifies with **`algorithms:['RS256']`** only (never accepts `none`/HS256).
3. **A valid service token → the summary.** A well-formed RS256 token signed by Identity's service key
   with `type:'service'` (and the required scope, §6) passes the guard and the summary is returned `200`.
4. **Non-clinical fields only.** The response contains exactly the `InternalDoctorSummary` fields (§3.1).
   The service never queries `consultations`, `medical_records`, `record_attachments`, or any note/
   diagnosis; `InternalDoctorSummaryDto.from()` cannot receive a clinical value. Verified by an
   assertion that the DTO key-set equals the contract key-set.
5. **Unknown `user_id` → `404`.** No non-deleted `doctor_profiles` row for the given `user_id` →
   `DoctorProfileNotFound` (404). A **soft-deleted** profile is treated as absent (the lookup filters
   `WHERE deleted_at IS NULL`). A patient-only user (no doctor profile) is likewise `404`.
6. **Look-up is by numeric `user_id`, never a header.** The subject comes from the path `{userId}`; the
   caller identity comes from the verified service token. `X-User-Id` (or any body field) is never read
   for identity or authorization (CLAUDE.md §14).
7. **Index-backed point read.** The profile fetch uses `uq_doctor_profiles_user_id`; specialty names are
   fetched in one batched query (no N+1), matching CLAUDE.md §7/§16.

---

## 5. Error codes

Stable `AppError` instances; `code` = the name. Guard errors live in `lib/service-auth/errors.ts`; the
not-found reuses the `doctors` module's error (CLAUDE.md §5.9, §15).

| ErrorName | HTTP | When |
|---|---|---|
| `InvalidServiceToken` | 401 | Missing/malformed/expired/bad-signature service token, wrong algorithm, missing `type:'service'` marker or required scope, **or a user token presented** to `/internal/*` |
| `DoctorProfileNotFound` | 404 | No non-deleted `doctor_profiles` row for the given `user_id` (reused from [`doctors/errors.ts`](../doctors/spec.md#5-error-codes)) |

Every response uses the envelope `{ success:false, error:{ code, message, correlationId } }`. The `401`
message is stable and non-revealing (it never distinguishes "no token" from "user token" from "expired"
to a caller).

---

## 6. Security

### 6.1 `requireServiceToken` guard (`lib/service-auth/`)

New reusable middleware — the callee half of the S2S trust model (CLAUDE.md §14,
`cross-service-integration` skill). It is the mirror of `lib/auth/authenticate.ts` (which verifies *user*
cookies) but for the `Authorization: Bearer` service token.

**Files**
- `lib/service-auth/require-service-token.ts` — the middleware.
- `lib/service-auth/types.ts` — `ServiceTokenClaims`, `ServiceCaller` (inline types forbidden in the
  middleware file — CLAUDE.md §6).
- `lib/service-auth/errors.ts` — `InvalidServiceTokenError = new AppError('InvalidServiceToken', 401, …)`.

**Verification steps (deny-by-default, all failures → `401 InvalidServiceToken`)**
1. Read the `Authorization` header; require the `Bearer <token>` scheme. Missing/malformed → `401`.
   (User tokens never appear here — they are an httpOnly cookie — so a user cannot reach this path with a
   cookie; a user token *pasted* into the header still fails step 3.)
2. `jwt.verify(token, env.serviceJwt.publicKey, { algorithms: ['RS256'] })` — RS256 only; never `none`/HS.
3. **Require `claims.type === 'service'`.** An Identity *user* access token lacks this marker (it carries
   `role`/`status`); its presence is what distinguishes a service token from a user token → user tokens
   are rejected.
4. **Require the expected scope** (e.g. `care:doctors:read` / an `internal` scope) — the exact claim name
   and value are owned by Identity ([Open questions](#8-open-questions)). Deny if absent/insufficient.
5. Attach `req.serviceCaller = { clientId, scopes }` (from the verified claims) for logging/audit — never
   an end-user identity. Call `next()`.

```ts
// lib/service-auth/types.ts
export interface ServiceTokenClaims {
  type?: string;          // MUST equal 'service'
  client_id?: string;     // issuing service client (claim name owned by Identity — confirm)
  scope?: string;         // space-delimited scopes (shape owned by Identity — confirm)
  aud?: string | string[];
}
export interface ServiceCaller { clientId: string; scopes: string[]; }
```

- **Never logs** the token, signature, or secret (CLAUDE.md §8). On failure it logs only the reason code
  + `correlationId`.
- **Network isolation** is the primary control: `/internal/*` is mounted outside `/api` and unreachable
  from the public internet ([security-and-privacy.md §3](../architecture/security-and-privacy.md)); the
  guard is defense-in-depth, not the sole barrier.

### 6.2 Env addition (**required — flagged**)

Care today has **no key to verify an incoming service token**:
`JWT_ACCESS_PUBLIC_KEY` verifies *user* tokens, and `SERVICE_CLIENT_ID`/`SERVICE_CLIENT_SECRET` only let
Care *obtain* a token. Add to `lib/config/env.ts` (zod schema, **no default** — a missing key must fail
loudly at boot, CLAUDE.md §8):

```ts
// RS256 PEM (single-line with `\n` escapes; normalized like JWT_ACCESS_PUBLIC_KEY).
// Identity's SERVICE-token public key — used by requireServiceToken to verify /internal/* callers.
SERVICE_JWT_PUBLIC_KEY: z.string().min(1),
```
exposed as:
```ts
serviceJwt: { publicKey: parsed.SERVICE_JWT_PUBLIC_KEY.replace(/\\n/g, '\n') },
```

> **This env var does not yet exist** (`src/lib/config/env.ts` has `JWT_ACCESS_PUBLIC_KEY`,
> `SERVICE_CLIENT_ID`, `SERVICE_CLIENT_SECRET`, but no service **verification** key). Adding it is part of
> this module's work. Whether it is a **separate** key or the **same** key Identity uses for access tokens
> is an [Open question](#8-open-questions) — if Identity signs both with one key, reuse
> `JWT_ACCESS_PUBLIC_KEY` and drop this var. The spec assumes a **separate service key** (clean key
> separation between token audiences).

### 6.3 RBAC / rate limiting
No user RBAC applies (no end user). No rate limiter on `/internal/*` — network isolation + scope are the
controls (rate limiting targets public/abuse-prone surfaces, CLAUDE.md §14; the outbound token exchange is
rate-limited on Identity's side).

---

## 7. Out of scope (this module)

- **The outbound service-token flow** (`lib/identity-client`, obtaining a token, the three integration
  cases and their failure policies) — that is the *caller* side (US2) and lives in
  [`integration-and-resilience.md`](../architecture/integration-and-resilience.md) + the hub. This module
  is only the *callee* endpoint.
- **Any second `/internal/*` endpoint** or any clinical S2S surface — `/internal/*` never carries clinical
  content (contract).
- **Issuing service tokens** — Identity is the S2S authority; Care only verifies.
- **Platform-altitude concerns** (the S2S trust model across services, capacity, deployment) — hub
  (`../vcare-hub/`), linked up, never copied down (CLAUDE.md §22).

---

## 8. Open questions

1. **Service-token verification key — separate or shared? (env decision).** Care needs a public key to
   verify incoming service tokens but has none. This spec adds `SERVICE_JWT_PUBLIC_KEY` (no default),
   assuming Identity signs service tokens with a **separate** key from user access tokens. **A human/hub
   must confirm:** if Identity uses **one** signing key for both audiences, reuse `JWT_ACCESS_PUBLIC_KEY`
   and drop the new var; if separate (assumed), the new var is required. Either way the guard must still
   require the `type:'service'` marker to reject user tokens.
2. **Service-token claim shape.** The exact claim names/values — the `type:'service'` marker, the scope
   claim name (`scope` vs `scopes`), the required scope value for this endpoint (`care:doctors:read`?), the
   client-id claim, and any `aud`/`iss` to enforce — are **owned by Identity** and are **not defined in
   Care's contract**. Confirm against Identity's contract / the hub before implementation; the spec uses
   placeholder names and enforces `type:'service'` + a required scope generically.
3. **Token-exchange path drift (caller side, adjacent).** `lib/identity-client` posts to
   `/internal/service-tokens`, while the PRD/skill reference `POST /internal/auth/token`. This does not
   affect the endpoint Care *exposes*, but the S2S round-trip is only end-to-end once both paths agree —
   flag for reconciliation with Identity's contract.
4. **Commercial fields in an "admin summary".** The contract's `InternalDoctorSummary` includes
   `consultationFee`/`currency`. These are **non-clinical** (commercial) and contract-defined, so the spec
   includes them; confirm they are intended for the Identity/admin-tooling consumer (no clinical leakage
   either way).

---

## 9. As-built

Implemented (`/develop`, 2026-07-29):

- **Guard** — `lib/service-auth/require-service-token.ts` (`requireServiceToken`), `lib/service-auth/types.ts`
  (`ServiceTokenClaims`, `ServiceCaller`, Express `Request.serviceCaller` augmentation), `lib/service-auth/errors.ts`
  (`InvalidServiceTokenError` = `AppError('InvalidServiceToken', 401)`). RS256-only verify against
  `env.serviceJwt.publicKey`; requires `type:'service'` (rejects user tokens); reads only the
  `Authorization: Bearer` header (never the cookie); never logs the token.
- **Env** — `SERVICE_JWT_PUBLIC_KEY` added to `lib/config/env.ts` (zod `z.string().min(1)`, no default,
  `\n`-normalized) → `env.serviceJwt.publicKey`. Assumes a **separate** service key (open-question #1).
- **Module** — `app/internal/` : `dto/internal-doctor-summary.response.dto.ts`
  (`InternalDoctorSummaryResponseDto.from(profile, specialtyNames)` — exactly the contract key-set),
  `service/internal.service.ts` (`InternalService` composing `DoctorsService.getProfileByUserId` +
  `SpecialtiesService.listByDoctorId`), `controller/internal.controller.ts`, `routes.ts`
  (`GET /doctors/:userId/summary` behind `requireServiceToken`, lazy DI resolve), `types.ts`
  (`DoctorSummaryView`), `tokens.ts` (`INTERNAL_TOKENS`), `register.ts` (`registerInternal`). **No** migration,
  entity, or repository (reads through services only).
- **Scope gating** — `type:'service'` enforced; the required-scope VALUE is captured for audit but not
  hard-gated pending Identity's contract (open-question #2), see `require-service-token.ts` step 4.
- **Tests** — `tests/unit/internal/{require-service-token,internal.service,internal.controller}.test.ts`
  (20 tests, green; §4 rules 1–7) + `tests/integration/internal.integration.test.ts` (user token → 401,
  service token → 200/404). Test infra: throwaway service keypair in `tests/setup.ts` + `tests/helpers/service-token.ts`.

**Pending (owned by the central reconciler, not this module):** mount `internalRoutes` at `/internal`
**outside** `/api` in `src/routes.ts`; then manual-QA CURL smoke.
