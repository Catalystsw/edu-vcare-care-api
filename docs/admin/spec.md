---
title: "Admin module — Spec (verification & suspension)"
owner: care-team
service: care-service
module: admin
status: approved
diataxis: reference
last_verified: 2026-07-29
tags: [module, admin, verification, suspension, us2, case-1, case-3, identity-client, audit, spec]
related:
  - brainstorm
  - ../prd/phase-1
  - ../doctors/spec
  - ../audit/spec
  - ../architecture/integration-and-resilience
  - ../adr/0003-degrade-vs-must-not-degrade-cross-service
  - ../adr/0006-file-storage-presigned-urls
  - ../../contracts/openapi.yaml
---

# Admin — Spec (verification & suspension · US2)

> **Contract is the source of truth.** This spec mirrors the `admin` tag of
> [`contracts/openapi.yaml`](../../contracts/openapi.yaml); on any divergence the contract wins and the gap
> is recorded under [§8 Open questions](#8-open-questions). Platform-altitude context (why the three
> integration cases have opposite failure policies) lives in the hub (`../vcare-hub/`) and in
> [ADR 0003](../adr/0003-degrade-vs-must-not-degrade-cross-service.md); this doc is Care-scoped.

---

## 1. Overview

The `admin` module is Care's **verification & suspension desk**. An admin lists doctor applications,
inspects one (with verification documents surfaced as **signed download URLs**, never raw keys), and drives
the two account-state transitions that couple Care's `verification_status` to Identity's account state:

- **Approve / reject** an application → **Case 1** (`IdentityClient.setUserStatus(userId, 'active'|'rejected')`),
  synchronous and required — surface **502** on upstream failure without leaving an inconsistent state.
- **Suspend** a doctor → **Case 3** (`IdentityClient.setUserStatus(userId, 'suspended')`), **must NOT degrade**
  — Care suspends locally first (immediate search-drop), then drives Identity with retry + alert, never
  swallowing the call.

**Owns (tables): none.** The module operates on `doctor_profiles` and `verification_documents` — owned by the
`doctors` module (US1) — **exclusively through `DoctorsService`** (CLAUDE.md §3: cross-module calls go through
services, never another module's repository). Its only schema contribution is a **supporting index** for the
admin-list keyset (§2).

**Key principles**
- **Deny-by-default, admin-only.** Every route is `authenticate` + `restrictTo('admin')`; the role comes from
  the verified JWT, never from a header/body (PRD decision #1, CLAUDE.md §14–15).
- **Care is the source of search eligibility** (PRD decision #2): approve ⇒ `verified`, suspend ⇒ `suspended`.
  Identity account state is kept in sync via Cases 1 & 3, but Care's `verification_status` is what gates search.
- **State transition + upstream call are one atomic decision.** A `502` from a required Identity call must be
  **retriable and idempotent** and must never leave Care and Identity disagreeing (§4).
- **Admins never read clinical notes** (CLAUDE.md §15) — this module touches credentials and account state only.
- **Every admin action is audited** via `AuditService.record` inside the action's transaction (US1 seam).
- **External addressing by `public_id` (UUID)** — the `{id}` path parameter is the `doctor_profiles.public_id`;
  numeric ids stay internal (PRD decision #8).
- **Credential files never transit responses or logs** — served only as short-lived signed GET URLs (ADR 0006).

**Dependencies**
- `doctors` module (US1) via **`DoctorsService`** — application reads (list/detail with documents),
  verification-status transitions, and document approve/reject. The admin module holds **no** repository over
  `doctor_profiles`/`verification_documents`.
- `audit` module (US1) via **`AuditService.record(entry, trx)`** — one audit row per admin action, committed
  atomically with the state change.
- `lib/identity-client` (**US2, specced in parallel**) via **`IdentityClient`** — `setUserStatus(...)`
  (Cases 1 & 3) and `getUsersByIds(...)` (Case 2 name hydration). The resilient `request()` wrapper
  (2 s timeout, retry/backoff, service-token, `correlationId` propagation) already exists at
  `src/lib/identity-client/`; these business methods land on top of it.
- `lib/storage` presigner (US1) via `DoctorsService` for the detail view's signed document URLs (ADR 0006).
- `lib/auth` (`authenticate`, `restrictTo`), `lib/idempotency`, `lib/validation`, `lib/http`
  (`sendSuccess`, `sendPaginated`, cursor parsing), `lib/logger`, `lib/knex` (transactions).

---

## 2. Database schema

The admin module **defines no tables**. It reads and writes `doctor_profiles` and `verification_documents`
(schema in [`doctors/spec.md` §2](../doctors/spec.md)) through `DoctorsService`.

Its **only** migration adds indexes that serve the admin-list query path (CLAUDE.md §7: every index comments
the query path it serves). Raw-SQL knex migration, append-only, with a real `down()`.

Migration `src/migrations/<ts>_admin_application_list_indexes.ts`:

| Index | Definition | Query path served |
|---|---|---|
| `idx_doctor_profiles_status_created_id` | `(verification_status, created_at DESC, id DESC) WHERE deleted_at IS NULL` | `GET /admin/applications?status=` — the common desk path: equality on `verification_status` then keyset order `(created_at DESC, id DESC)`. Composite order = equality col first, then the range/sort cols. |
| `idx_doctor_profiles_created_id` | `(created_at DESC, id DESC) WHERE deleted_at IS NULL` | `GET /admin/applications` with **no** `status` filter — the keyset scan over all live applications. |

> The US1 `idx_doctor_profiles_verification_status (verification_status) WHERE deleted_at IS NULL` remains for
> the US3 search eligibility filter; the composite above supersedes it for the admin list's filter-plus-sort.
> No FK is added (admin owns no columns); `verification_documents` reads reuse the US1
> `idx_verification_documents_doctor_id`.

---

## 3. API contract

Base path `/api`. **Every** endpoint requires a valid **user** access token (RS256, verified locally against
Identity's public key) **and** the `admin` role (`restrictTo('admin')`), deny-by-default. The `{id}` path
parameter is the target `doctor_profiles.public_id` (UUID). Controllers return DTOs, never entities. Envelope
per CLAUDE.md §16. Error `code` = the `AppError` name (§5).

| # | Method | Path | Auth | Idempotency | Body DTO | Success | Response DTO |
|---|---|---|---|---|---|---|---|
| 1 | GET | `/admin/applications` | admin | — | — (query) | `200` | `DoctorApplicationListResponse` (paginated) |
| 2 | GET | `/admin/applications/{id}` | admin | — | — | `200` | `DoctorApplicationResponse` |
| 3 | PATCH | `/admin/applications/{id}/approve` | admin | middleware on (header optional) | `AdminReviewDecisionDto` (optional) | `200` | `DoctorApplicationResponse` |
| 4 | PATCH | `/admin/applications/{id}/reject` | admin | middleware on (header optional) | `AdminReviewDecisionDto` (**body required**) | `200` | `DoctorApplicationResponse` |
| 5 | PATCH | `/admin/doctors/{id}/suspend` | admin | middleware on (header optional) | `SuspendRequestDto` (**required**) | `200` | `DoctorResponse` |

Idempotency uses `idempotency()` (non-strict; CLAUDE.md §10) on the three PATCHes — the middleware runs on
every write and the `Idempotency-Key` header is **optional** (per the contract's `IdempotencyKey` parameter).
Strict mode is reserved for booking/reschedule/cancel and is **not** used here. **The middleware caches only
successful (2xx) responses** so a `502` from a required Identity call can be safely retried with the same key
(§4, rule 3) — flagged in §8 if the shared middleware caches non-2xx.

### 3.1 `GET /admin/applications` — list applications (paginated)

- **Query filters / paging** (`AdminApplicationsQueryDto`, `class-validator`, `@Type` coercion):

  | Param | Type | Rule |
  |---|---|---|
  | `status` | string | `@IsOptional() @IsEnum(VerificationStatus)` — one of `pending, under_review, verified, rejected, suspended`; else `400` |
  | `cursor` | string | `@IsOptional() @IsString()` — opaque, from a prior `meta.nextCursor` |
  | `limit` | integer | `@IsOptional() @IsInt() @Min(1) @Max(100)` — default 20 |

- **Sort:** fixed `created_at DESC, id DESC`. The contract declares **no** `sortBy`/`sortOrder` for this
  endpoint, so none are accepted (mirrors the `audit` spec; PRD decision-#6 divergence noted in §8). The
  `sortBy` allow-list is conceptually `{created_at}` — the only indexed sort column — but is not surfaced
  until the contract adds the parameter.
- **Pagination:** cursor keyset over `(created_at DESC, id DESC)`; fetch `limit + 1` to compute `hasMore`;
  return via `sendPaginated` as `{ success, data, meta:{ nextCursor, hasMore, count } }`.
- **Name hydration (Case 2):** applicant names are batch-hydrated via
  `IdentityClient.getUsersByIds(userIds)` (≤100 ids/call, Redis-cached, **degrade never fail** — on Identity
  outage the list still returns with a **placeholder** name). **See §8** — the contract's `DoctorApplication`
  schema has no name field, so hydration currently has no wire landing spot; the batched call + placeholder
  policy are specified so the field is a one-line add once the contract carries it.
- **Response `200`** — `DoctorApplicationListResponse`: `data: DoctorApplication[]` (each `{ doctor, documents }`
  per the contract), `meta: PageMeta`.
- **Status codes:** `200` · `400 BadRequest` (invalid `status`/`limit`) · `401 Unauthorized` · `403 Forbidden`.

### 3.2 `GET /admin/applications/{id}` — application detail

- **Path:** `{id}` = `doctor_profiles.public_id` (UUID).
- **Behaviour:** returns the full `DoctorApplication` — the `Doctor` plus its `verification_documents`, each
  document exposed as a **freshly minted short-lived signed GET URL** (`signedUrl`), computed per request via
  the `lib/storage` presigner through `DoctorsService` (ADR 0006). The raw storage key is **never** returned
  or logged. Reading the detail is an auditable credential-file access (`AuditService.record`,
  `doctor_profile` / `document.view`; see §6).
- **Response `200`** — `DoctorApplicationResponse` (`data: DoctorApplication`).
- **Status codes:** `200` · `401` · `403` · `404 ApplicationNotFound` (no live profile for that `public_id`).

### 3.3 `PATCH /admin/applications/{id}/approve` — Case 1 → `active`

- **Body** — `AdminReviewDecisionDto` (**optional**): `note?: string` — `@IsOptional() @IsString() @MaxLength(200)`
  (contract field name is `note`).
- **Effect** (single service-owned transaction; ordering in §4 rule 2):
  1. set the doctor `verification_status = 'verified'`;
  2. set the doctor's `pending` verification documents to `approved`, stamping `reviewed_by = adminUserId`
     and `review_note = note`;
  3. `AuditService.record({ action: 'doctor.approve', entityType: 'doctor_profile', entityId, actorUserId, metadata:{ decision:'approve' } }, trx)`;
  4. call `IdentityClient.setUserStatus(doctorUserId, 'active')` **before commit** — on failure roll back and
     return **502** (`UpstreamIdentityError`); on success commit.
- **Response `200`** — `DoctorApplicationResponse` (the now-`verified` application).
- **Status codes:** `200` · `401` · `403` · `404 ApplicationNotFound` · `409 InvalidApplicationState`
  (e.g. approving a `suspended`/`rejected` profile) · `502 UpstreamIdentityError` (Identity call failed).
  Re-approving an already-`verified` application is an **idempotent `200`** (§4 rule 4).

### 3.4 `PATCH /admin/applications/{id}/reject` — Case 1 → `rejected`

- **Body** — `AdminReviewDecisionDto` (**body required**, contract `requestBody.required: true`):
  `note: string` — `@IsString() @IsNotEmpty() @MaxLength(200)` (the rejection **reason**; the task requires a
  reason, so `note` is enforced non-empty here even though the contract schema does not list it in
  `required` — §8).
- **Effect** — identical transactional ordering to approve, with `verification_status = 'rejected'`, documents
  set to `rejected` (`reviewed_by`/`review_note`), `AuditService.record({ action:'doctor.reject', … metadata:{ decision:'reject', reason:'provided' } })`,
  then `IdentityClient.setUserStatus(doctorUserId, 'rejected')` before commit.
- **Response `200`** — `DoctorApplicationResponse`.
- **Status codes:** `200` · `400 BadRequest` (missing/empty `note`) · `401` · `403` · `404 ApplicationNotFound`
  · `502 UpstreamIdentityError`. (The contract does **not** declare `409` for reject — §8.)

### 3.5 `PATCH /admin/doctors/{id}/suspend` — Case 3 → `suspended` (must-not-degrade)

- **Body** — `SuspendRequestDto` (**required**): `reason: string` — `@IsString() @IsNotEmpty() @MaxLength(200)`.
- **Effect** (§4 rule 5 — the opposite failure policy):
  1. **Transaction (durable, committed first):** set `verification_status = 'suspended'` (the doctor
     **immediately drops from search** and accepts no new bookings — CLAUDE.md §13.7) and
     `AuditService.record({ action:'doctor.suspend', entityType:'doctor_profile', entityId, actorUserId, metadata:{ reason:'provided' } }, trx)`; **commit**.
  2. **Drive Identity (Case 3, must-not-degrade):** `IdentityClient.setUserStatus(doctorUserId, 'suspended')`
     with retry + backoff (the resilient `request()` wrapper). On persistent failure **do not roll back and
     do not swallow** — hand the revocation to a **durable retry** (outbox/persisted-marker) and emit a
     **critical alert** (observability). Care stays `suspended` (the safe direction); the HTTP response is
     still `200` (the contract declares **no** `502` for suspend — the guarantee is durability + alert, not a
     synchronous failure to the caller).
  3. **Future consultations are flagged for admin follow-up, never auto-cancelled** — admins resolve them via
     the US4 admin-unrestricted cancel/reschedule path
     ([consultations-lifecycle §7](../architecture/consultations-lifecycle.md)). The `consultations` table
     ships in **US4**; in US2 this is a documented forward hook (no rows to flag yet) — see §8.
- **Response `200`** — `DoctorResponse` (the now-`suspended` doctor). Suspending an already-`suspended` doctor
  is an idempotent `200`.
- **Status codes:** `200` · `400 BadRequest` (missing/empty `reason`) · `401` · `403` · `404 ApplicationNotFound`.

### 3.6 Response DTOs

Admin controllers **reuse the `doctors` module response DTOs** (they map the same entities): `DoctorDto`
(→ `DoctorResponse.data`), `VerificationDocumentDto` (`from(entity, signedUrl)`), and `DoctorApplicationDto`
(`{ doctor: DoctorDto, documents: VerificationDocumentDto[] }`, each document with a fresh `signedUrl`). The
list wraps `DoctorApplicationDto[]` in `sendPaginated`. No admin-specific response DTO is introduced; the
admin module adds only **request** DTOs (§3.1, §3.3–3.5). All shapes mirror the contract schemas
`Doctor`, `VerificationDocument`, `DoctorApplication`.

---

## 4. Business rules (unit-test each — mock `DoctorsService`, `IdentityClient`, `AuditService`)

1. **Admin-only, deny-by-default.** Every route rejects an anonymous request `401` and an authenticated
   non-admin `403` **before** any read/write. The role is read from the verified JWT, never a header/body.
2. **Approve is atomic across Care state + audit + upstream.** In one service-owned transaction the service
   (a) flips `verification_status → 'verified'`, (b) approves the pending documents, (c) writes the
   `doctor.approve` audit row on the `trx`, then (d) calls `IdentityClient.setUserStatus(userId,'active')`
   **before commit**. If the Identity call **fails**, the transaction **rolls back** (Care reverts to the
   prior status, no audit row persists) and the endpoint returns **`502 UpstreamIdentityError`**. On success
   the transaction commits. **Care and Identity never disagree** — either both move or neither does.
3. **A `502` on approve/reject is retriable and idempotent.** Because (a) the endpoint is idempotency-wrapped
   and the middleware **does not cache non-2xx**, a retry re-executes; (b) a rolled-back approve left Care in
   its prior reviewable state, so the retry cleanly re-runs; and (c) `IdentityClient.setUserStatus` is
   idempotent (setting `active` when already `active` is a no-op). A retry therefore converges without
   double-applying or corrupting state.
4. **Re-approving a `verified` (or re-rejecting a `rejected`) application is an idempotent `200`.** The
   service treats the already-terminal same-decision case as a success (re-driving the idempotent Identity
   call), not a `409`. A **conflicting** transition — approving a `suspended`/`rejected` profile — is
   `409 InvalidApplicationState`. Valid source states for approve/reject are `{pending, under_review}` (plus
   the same-decision idempotent case).
5. **Suspend commits Care state first, then drives Identity must-not-degrade.** The service commits
   `verification_status='suspended'` + the `doctor.suspend` audit row **first** (immediate search-drop), then
   calls `IdentityClient.setUserStatus(userId,'suspended')` with retry/backoff. On persistent upstream
   failure it **does not roll back**, **does not swallow** — it enqueues a durable retry + emits a critical
   alert and still returns `200`. (Unit test: Identity failure ⇒ Care stays `suspended`, alert emitted,
   `record` called, no exception surfaced to the client as a suspension-undo.)
6. **Suspend drops the doctor from search immediately.** Setting `verification_status='suspended'` breaks the
   US3 eligibility predicate (`verified AND is_accepting_patients AND deleted_at IS NULL`) — asserted at the
   state-transition boundary; the doctor accepts no new bookings from that commit onward (CLAUDE.md §13.7).
7. **Suspend never auto-cancels consultations.** The suspend path issues **no** write against `consultations`
   — future appointments are flagged for admin follow-up and handled via the US4 unrestricted cancel path.
   (Unit test: suspend performs no consultation mutation.)
8. **Every admin action is audited.** Approve, reject, and suspend each call `AuditService.record` exactly
   once (inside the state transaction), with `actorUserId` from the verified JWT subject and `metadata`
   carrying ids/decision/`reason:'provided'` only — **never** the reason free-text or any PII (CLAUDE.md §8,
   §15; audit spec §4). A rolled-back approve/reject writes no audit row (rule 2).
9. **Reject requires a reason.** An empty/missing `note` is `400 BadRequest` before any state change.
10. **Detail returns signed URLs, never raw keys.** `GET /admin/applications/{id}` maps each document through
    the presigner to a short-lived `signedUrl`; the object-storage key never appears in the response or logs
    (ADR 0006). The access is audited.
11. **List name hydration degrades, never fails (Case 2).** When `IdentityClient.getUsersByIds` throws or
    times out, the list still returns applications with a **placeholder** display name — the endpoint never
    `502`s over a cosmetic name (ADR 0003). (Unit test: Identity down ⇒ `200` with placeholder names.)
12. **Idempotent PATCHes.** Replaying a PATCH with the same `Idempotency-Key` returns the cached successful
    response without re-driving state; a first attempt that returned `502` is **not** cached, so its retry
    re-executes (rule 3).

---

## 5. Error codes

Stable `AppError` instances in `src/app/admin/errors.ts` (name = wire `code`; §16 envelope). Guard/shared
errors from `lib/auth` / `lib/validation` are listed for completeness.

| ErrorName | HTTP | When |
|---|---|---|
| `UpstreamIdentityError` | 502 | A **required** Identity call (Case 1, approve/reject `setUserStatus`) failed; Care state is rolled back and the action is retriable (rule 2–3). Wraps the `IdentityClient` `AppError` (`IdentityRequestFailed`/`IdentityUnreachable`/`IdentityTokenExchangeFailed`) into one stable admin code. |
| `InvalidApplicationState` | 409 | Approve/reject from a non-reviewable state (e.g. approving a `suspended`/`rejected` profile). |
| `ApplicationNotFound` | 404 | No live `doctor_profiles` row for the `{id}` public_id (also the cross-owner/absent-resource case). |
| `Unauthorized` | 401 | Missing/invalid user JWT (`lib/auth`). |
| `Forbidden` | 403 | Authenticated non-admin (`restrictTo('admin')`). |
| `BadRequest` | 400 | Invalid query/body (`validateBody` / query DTO) — bad `status`, `limit`, or empty `note`/`reason`. |

Suspend surfaces **no** `502` — Case 3's must-not-degrade guarantee is durable retry + alert, not a synchronous
upstream error (§3.5, §4 rule 5). Every response uses `{ success:false, error:{ code, message, correlationId } }`.

---

## 6. Security

- **Auth & RBAC** — `authenticate` (RS256 user JWT verified locally against Identity's public key) →
  `restrictTo('admin')` on every route; deny-by-default. Role comes from the verified JWT; `X-User-Id` and any
  client-supplied identity are **never** trusted (CLAUDE.md §14–15; `rbac-ownership-guard` skill).
- **Service-to-service** — all Identity calls go through `IdentityClient`, which obtains a short-lived scoped
  **service token** (client-credentials), applies a **2 s timeout + retry/backoff**, and **propagates
  `correlationId`** for cross-service tracing (CLAUDE.md §14; `cross-service-integration` skill). The admin
  module never calls Identity's HTTP API directly.
- **Opposite failure policies (binding, ADR 0003).** Case 1 (approve/reject) is *synchronous & required* —
  failure surfaces as `502`, state rolled back. Case 3 (suspend) *must not degrade* — retried until success +
  alerted, never swallowed, Care never un-suspends on upstream failure. Case 2 (list hydration) *degrades,
  never fails* — placeholder name on Identity outage.
- **Credential files (ADR 0006)** — the detail view mints short-lived presigned **GET** URLs per request for
  the admin viewer; the private bucket and object keys are never exposed in responses or logs. Every
  credential-file access (list, detail) is audited.
- **Audit integrity** — `actorUserId` is set from the verified JWT subject (`req.user.id`), never client
  input; `metadata` carries ids/decision codes only (`reason:'provided'`, never the free-text reason or PII).
- **No clinical data** — admins act on account state and credentials only; the module has no path to clinical
  notes (CLAUDE.md §13.19).
- **Rate limiting** — the state-changing PATCHes are privileged, low-volume, admin-authenticated writes; apply
  the platform rate limiter as a defence-in-depth guard against a compromised-admin loop.
- **Validation** — every body through `validateBody(Dto)` with whitelist (strips unknown keys; a client can
  never inject `verification_status`, `userId`, or `reviewed_by`).

---

## 7. Out of scope (this module)

- **Application intake & self-service** (`POST /doctors/apply`, `PATCH /doctors/me`, document upload/record) →
  `doctors` module (US1).
- **The `IdentityClient` business methods themselves** (`setUserStatus`, `getUsersByIds`) and the
  service-token flow → `lib/identity-client` (US2, specced in parallel); this spec consumes them.
- **The `AuditService` writer + `GET /audit-logs`** → `audit` module (US1); this spec is a consumer.
- **Consultation cancellation / the unrestricted admin cancel-reschedule path**, and the actual flagging of a
  suspended doctor's future consultations → `consultations` module (US4). US2 leaves a documented forward hook.
- **Discovery / search eligibility filtering / slot computation** → US3 `doctors` (discovery) + `schedules`.
- **The durable retry / outbox / alerting infrastructure** for Case 3 — the *policy* (retry + alert, never
  swallow) is specified here; the reusable delivery mechanism is platform/ops infra (hub) referenced, not
  built in this module.
- Platform-altitude concerns (authentication/account state → Identity; capacity/deployment/NFR) → the hub.

---

## 8. Open questions

1. **Case 2 hydration has no wire field on the admin list (contract conflict).** The task requires applicant
   **names** hydrated into `GET /admin/applications` (and detail), but the contract's `DoctorApplication.doctor`
   is the `Doctor` schema, which carries `userId` but **no name/`displayName`**. Since the contract wins, this
   spec returns the contract shape (no name) and specifies the batched, cached, degrade-never-fail hydration
   so it is one line to surface once a field exists. **Needs a human call:** add `applicantName` (or
   `displayName`) to `DoctorApplication` in the contract (recommended), or drop name hydration from the admin
   list?
2. **Holding a transaction open across the Identity call vs. an outbox (approve/reject).** §4 rule 2 keeps
   Care and Identity consistent by calling `setUserStatus` **inside** the state transaction (rollback on
   failure → clean `502`). This holds a row lock for up to the 2 s upstream timeout — acceptable for a
   low-frequency admin action, but an alternative (commit an intermediate state + drive Identity + a
   compensating retry) trades stronger consistency for shorter locks. **Confirm** the transaction-wrapping
   ordering is acceptable, or adopt the outbox pattern uniformly.
3. **Idempotency middleware must not cache `5xx`.** Retriability of the approve/reject `502` (rule 3) assumes
   the shared `idempotency()` middleware caches only 2xx responses. If it currently caches all responses, a
   retry with the same key would replay the `502` and the action could never complete. **Confirm** the
   middleware's caching predicate (and fix it if it caches non-2xx).
4. **Durable Case-3 retry mechanism (suspend).** ADR 0003 calls for "retry until success + alert" — a
   persisted retry/outbox with paging. Phase-1 minimum here is in-request retry + a persisted
   pending-revocation marker + a critical alert. **Needs a decision** on the concrete delivery mechanism
   (queue vs. persisted marker + cron) and where it lives (this module vs. shared infra).
5. **Reject: contract omits `409` and marks `note` optional in the schema.** The contract's reject declares
   `requestBody.required: true` but `AdminReviewDecision.note` is not in `required`, and no `409` is listed.
   This spec enforces a non-empty `note` (`400` otherwise) and does not `409` on an unusual source state
   (lenient, per contract). **Confirm** reject should require a reason (recommended) and whether an invalid
   source state should be `409` (would require a contract update).
6. **Flagging a suspended doctor's future consultations (US2↔US4 ordering).** The `consultations` table ships
   in US4, so US2's suspend cannot literally flag rows yet. This spec makes suspend a no-op against
   consultations and relies on the US4 admin-unrestricted cancel path. **Confirm** whether US4 should add an
   explicit follow-up flag/notification, or whether "flag" means the operational admin-cancel workflow only.
7. **`sortBy` allow-list vs. contract (PRD decision #6).** The contract's `GET /admin/applications` declares
   only `status` + `cursor` + `limit` — no `sortBy`/`sortOrder`. This spec follows the contract (fixed
   `created_at DESC, id DESC`). If per-list `sortBy` is later wanted, the allow-list is `{created_at}` and the
   contract must be amended first (mirrors the `audit` spec resolution).

---

## 9. As-built

Implemented (US2, `/develop` 2026-07-29). Module skeleton under `src/app/admin/` (owns no table):
`tokens.ts` (`ADMIN_SERVICE`/`ADMIN_CONTROLLER`), `register.ts` (`registerAdmin`), `routes.ts`
(`adminRoutes`, 5 routes), `enums.ts`, `errors.ts`, `types.ts`, `service/admin.service.ts`,
`controller/admin.controller.ts`, and `dto/` (`AdminApplicationsQueryDto`, `AdminReviewDecisionDto`
+ `RejectDecisionDto`, `SuspendRequestDto`, `AdminApplicationListItemDto`). Migration
`src/migrations/20260728002020_add_admin_indexes.ts` adds the two admin-list composite indexes (§2).

**Consumed committed seams:** `DoctorsService.{getByPublicId, setVerificationStatus (conn-composable),
listApplications, getMyApplication}` (the last minting signed document URLs for detail + post-transition
reads); `AuditService.record(entry, conn)`; `IdentityClient.{setUserStatus, hydrateUsers}`.

**Deltas vs. this spec (constrained to `src/app/admin/**`):**
- Case-2 name hydration lands on an admin-only `AdminApplicationListItemDto.applicantName` (placeholder
  `"Unknown applicant"` on Identity outage), since the contract `Doctor` schema carries no name (§8 #1).
- Approve/reject perform the `verification_status` flip + audit + required Identity call only; the
  per-document approve/reject (§3.3 step 2) is deferred — the committed `DoctorsService` exposes no
  document-decision method and this build could not extend it.
- Detail and post-transition application reads reuse `DoctorsService.getMyApplication(userId)` (resolved
  from the public_id) to surface documents as signed URLs.

**Deferred wiring (a later mount pass, NOT this build):** `registerAdmin(container)` in
`src/lib/di/container.ts` (after `registerDoctors`) and mount `adminRoutes` at `/admin` in
`src/routes.ts`. Until then the integration suite and manual CURL are blocked.

**Tests:** `tests/unit/admin/` — `admin.service.test.ts` (business rules §4), `admin-guard.test.ts`
(admin-only 401/403/200 over all 5 routes), `admin-idempotency.test.ts` (2xx replay + non-2xx not
cached). 32 unit tests pass; `npx tsc --noEmit` clean. Integration test pending the mount pass.

---

### Appendix — module skeleton (CLAUDE.md §5)

Files under `src/app/admin/` (register service + controller in `lib/di/container.ts`, mount route in
`src/routes.ts`). The module owns **no tables**, **no entity**, and **no repository** — it reuses the
`doctors` entities/DTOs and reaches the DB only via `DoctorsService`.

| File | Contents |
|---|---|
| `dto/admin-applications-query.dto.ts` | request query DTO — `class-validator` (`@IsOptional`, `@IsEnum(VerificationStatus)`, `@IsInt/@Min/@Max`, `@Type` coercion) for `status` (+ shared `cursor`/`limit`). |
| `dto/admin-review-decision.dto.ts` | `AdminReviewDecisionDto` — `note?: string` (`@IsOptional @IsString @MaxLength(200)` for approve; the same DTO validated as **required non-empty** on reject via the controller/service, or a `RejectDecisionDto` subclass with `@IsNotEmpty`). |
| `dto/suspend-request.dto.ts` | `SuspendRequestDto` — `reason: string` (`@IsString @IsNotEmpty @MaxLength(200)`). |
| `service/admin.service.ts` | `@injectable() AdminService` — depends on `DoctorsService`, `IdentityClient`, `AuditService`. Methods `listApplications(query)`, `getApplication(publicId)`, `approve(publicId, adminUserId, note?)`, `reject(publicId, adminUserId, note)`, `suspend(publicId, adminUserId, reason)`. **Owns the transactions** and the Case-1/Case-3 ordering (§4). Throws `AppError`. Registered in `container.ts`. |
| `controller/admin.controller.ts` | `@injectable()`, arrow methods; `validateBody`/query → `service.*` → map via reused `doctors` DTOs → `sendSuccess`/`sendPaginated`; `catch(err){next(err)}`. Reads `adminUserId` from `req.user.id`. Registered in `container.ts`. |
| `routes.ts` | 5 routes; each wires `authenticate` → `restrictTo('admin')`; the three PATCHes add `idempotency()`. Controller resolved from DI, mounted at `/admin/*` in `src/routes.ts`. |
| `enums.ts` | Reuses `VerificationStatus` (doctors) and `AuditAction`/`AuditEntityType` (audit — `doctor.approve/reject/suspend`, `doctor_profile` already defined). A local `AdminDecision` (`approve`/`reject`) string enum for metadata if needed. |
| `errors.ts` | exported `AppError` instances — `UpstreamIdentityError = new AppError("UpstreamIdentityError", 502)`, `InvalidApplicationStateError = new AppError("InvalidApplicationState", 409)`, `ApplicationNotFoundError = new AppError("ApplicationNotFound", 404)`. |
| `types.ts` | `AdminApplicationFilter`, `AdminReviewCommand`, `AdminSuspendCommand` (no inline types in service/controller — CLAUDE.md §6). |

### Appendix — seams this module needs (added alongside US2)

- **`DoctorsService`** gains admin-facing methods (owned by the `doctors` module, called by `AdminService`):
  `listApplications(filter, page, conn?)`, `getApplicationByPublicId(publicId, conn?)` (with signed doc URLs),
  `setVerificationStatus(publicId, status, reviewedBy, note, conn)`, and
  `setDocumentsDecision(doctorId, decision, reviewedBy, note, conn)` — all `conn`-composable so `AdminService`
  runs them inside its transaction.
- **`IdentityClient`** gains `setUserStatus(userId, status, { correlationId }): Promise<void>` (Cases 1 & 3,
  on top of the existing `request()` wrapper) and `getUsersByIds(ids, { correlationId }): Promise<UserSummary[]>`
  (Case 2, batched ≤100 + Redis-cached, degrade-never-fail) — **specced in parallel** in the `identity-client`
  work; this module is their first consumer.
