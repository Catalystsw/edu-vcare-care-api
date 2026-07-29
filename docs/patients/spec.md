---
title: "Patients module — Spec (profiles & record access · US4)"
owner: care-team
service: care-service
module: patients
status: approved
diataxis: reference
last_verified: 2026-07-28
tags: [module, patients, profiles, ownership, rbac, spec, us4]
related:
  - brainstorm
  - ../prd/phase-1
  - ../architecture/data-model
  - ../architecture/medical-records
  - ../doctors/spec
  - ../../contracts/openapi.yaml
---

# Patients — Spec (profiles & record access · US4)

> **Contract is the source of truth.** This spec mirrors the `patients` tag of
> [`contracts/openapi.yaml`](../../contracts/openapi.yaml); on any divergence the contract wins and the
> gap is recorded under [Open questions](#9-open-questions).
> **Record listing (`GET /patients/{id}/records`) is delivered in US5** by the `records` module — this
> spec fixes the **patient-side access rule** and the delegation seam only (§3.4, §7).

---

## 1. Overview

The `patients` module owns the **patient-side profile** and the **access surface** for reading a patient
profile. Every authenticated user who is not acting as a doctor is a patient by default (PRD #1); the
profile is created **lazily** on first use (PRD #3). The profile carries the `timezone` used to render
slots to the patient and light medical context (allergies, chronic conditions) a doctor sees before a
visit.

**Owns (tables):** `patient_profiles`.

**Key principles**
- **One profile per Identity user** — a partial unique index (`WHERE deleted_at IS NULL`) is the arbiter
  of the concurrent-create race (CLAUDE.md §7).
- **`user_id` is a cross-service reference, never an FK** — Care never reads Identity's DB (CLAUDE.md §1).
- **Lazy upsert** — no row exists until the first `PATCH /patients/me` (or first booking, owned by
  `consultations`). `GET /patients/me` before that returns `404` (PRD #3).
- **Ownership resolved server-side** from the verified JWT subject; never from a request field,
  `patientId`, or `X-User-Id` (CLAUDE.md §14–15, `rbac-ownership-guard`).
- **External addressing by `public_id` (UUID)**; numeric ids are internal only (PRD #8).
- **Cross-owner access to a patient profile returns `404`, not `403`** — the existence of a profile you
  may not see is itself sensitive (CLAUDE.md §15).
- **A doctor reaches a patient profile only via a real consultation relationship**, verified by a query,
  not a role claim ("is a doctor" ≠ "is THIS patient's doctor" — `rbac-ownership-guard`).
- **Patients never write clinical fields** — editable data is profile-only; clinical fields live on
  `medical_records` (US5), written only by the assigned doctor.

**Dependencies**
- `consultations` module (US4) — supplies the **consulted-patient relationship** query via a narrow port
  (§4, §7); reads the `consultations` table this module never touches directly.
- `doctors` module (US1/US3) — resolves the caller's own `doctor_profiles.id` from the JWT `user_id` to
  evaluate the relationship check (§3.3).
- `records` module (US5) — supplies the record listing for `GET /patients/{id}/records` via a port (§7).
- `lib/auth` (`authenticate`), `lib/idempotency`, `lib/validation`, `lib/http`, `pkg/utils/time.ts`
  (tz validity) — bootstrap infra, in place.

---

## 2. Database schema

Raw-SQL knex migration (CLAUDE.md §7, `write-migration` skill), append-only; every index comments the
query path it serves. `TIMESTAMPTZ` UTC throughout; soft-delete; no default on the critical `timezone`
column (set explicitly by the service).

### 2.1 `patient_profiles`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external addressing (PRD #8) |
| `user_id` | `BIGINT NOT NULL` | Identity user reference — **not an FK** (cross-service) |
| `date_of_birth` | `DATE NULL` | absence is meaningful (optional profile field) |
| `gender` | `VARCHAR(20) NULL` | free-form; contract does not enumerate |
| `blood_type` | `VARCHAR(3) NULL` | e.g. `A+`, `O-`, `AB+` |
| `allergies` | `TEXT NULL` | patient-editable medical context |
| `chronic_conditions` | `TEXT NULL` | patient-editable medical context |
| `timezone` | `VARCHAR(64) NOT NULL` | **IANA tz, no default** — renders slots to the patient; validated in the service |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete |

**Indexes / constraints**
- `uq_patient_profiles_user_id` — **partial unique** `(user_id) WHERE deleted_at IS NULL` → enforces
  *one active profile per user* (the DB is the arbiter of the concurrent lazy-create race) **and** covers
  the by-`user_id` lookup on the `GET`/`PATCH /patients/me` hot path.
- `uq_patient_profiles_public_id` — unique `(public_id)` → external-id lookup for `GET /patients/{id}`
  and `GET /patients/{id}/records`.

> `timezone` carries **no DB default** (CLAUDE.md §7 — critical column). The service supplies it on
> create (from the request or a JWT tz claim) and rejects a create without one (§4 rule 2).

### 2.2 Cross-module: consultations relationship index (dependency, not owned here)

The doctor↔consulted-patient check (§4 rule 4) reads `consultations` with an **equality** predicate on
`(doctor_id, patient_id)`. The existing `idx_consultations_doctor_id_starts_at` (equality-then-range on
`starts_at`) does **not** serve this path. The `consultations` migration (US4) must therefore add:

- `idx_consultations_doctor_id_patient_id` — `(doctor_id, patient_id)` → supports the relationship
  existence probe `WHERE doctor_id = ? AND patient_id = ? AND status = ANY(?)` (no N+1, index-backed).

This index belongs to the `consultations` table's migration; it is listed here because the `patients`
access rule depends on it. See [Open questions](#9-open-questions) if `consultations` lands after this
module in the US4 order.

---

## 3. API contract

Base path `/api`. All endpoints require a valid **user** access token (RS256, verified locally against
Identity's public key); the acting user is the verified JWT subject — `X-User-Id` and any client-supplied
identity are never trusted. Controllers return DTOs, never entities. Envelope per CLAUDE.md §16.

| # | Method | Path | Auth / access | Idempotency | Body DTO | Success | Response DTO |
|---|---|---|---|---|---|---|---|
| 1 | GET | `/patients/me` | authenticated; own profile | — | — | `200` | `PatientResponseDto` |
| 2 | PATCH | `/patients/me` | authenticated; own profile (lazy-upsert) | middleware on (header optional) | `PatientUpdateDto` | `200` | `PatientResponseDto` |
| 3 | GET | `/patients/{id}` | self **or** a doctor who consulted this patient | — | — | `200` | `PatientResponseDto` |
| 4 | GET | `/patients/{id}/records` | self **or** the assigned doctor (US5) | — | — | `200` | `MedicalRecordListResponseDto` (US5) |

- **Idempotency** uses `idempotency()` non-strict (CLAUDE.md §10): the middleware runs on the `PATCH`
  write; the `Idempotency-Key` header is optional (the contract marks no idempotency parameter on
  `/patients/me`). Strict mode is reserved for booking/reschedule/cancel.
- **Pagination** — only endpoint #4 is a list; it is **cursor-paginated** (`cursor`, `limit` default 20 /
  max 100) per the contract and CLAUDE.md §9, returned via `sendPaginated`. Endpoints #1–#3 are single
  objects.

### 3.1 Request DTO (`class-validator`)

**`PatientUpdateDto`** — `PATCH /patients/me` (all optional; partial update — at least one field required)
- `dateOfBirth?: string | null` — `@IsOptional() @IsDateString()` (RFC 3339 `date`); a past date
  (`chk`: not in the future) enforced in the service.
- `gender?: string | null` — `@IsOptional() @IsString() @MaxLength(20)`
- `bloodType?: string | null` — `@IsOptional() @IsString() @MaxLength(3)`
- `allergies?: string | null` — `@IsOptional() @IsString()`
- `chronicConditions?: string | null` — `@IsOptional() @IsString()`
- `timezone?: string` — `@IsOptional() @IsString()` + IANA validity check (`pkg/utils/time.ts`; reject
  `400 InvalidTimezone` if not a valid zone). **Required on create** — enforced in the service, not the
  DTO, because the requirement depends on whether a row already exists (§4 rule 2).
- **Not settable via this DTO:** `userId`, `publicId`, `id`, timestamps — the validation whitelist strips
  unknown keys, so privileged/immutable fields can never be injected.

`GET` endpoints take no body. Path `{id}` is the profile's `public_id` (UUID) (`pathId` in the contract;
validated `@IsUUID('4')` at the controller).

### 3.2 Response DTO

**`PatientDto`** (`PatientResponseDto.data`, plain class, static `from(entity)`)
```
{ id: uuid (public_id), userId: int64, dateOfBirth: date|null, gender: string|null,
  bloodType: string|null, allergies: string|null, chronicConditions: string|null,
  timezone: string }
```
Wrapped in `{ success:true, data }` via `sendSuccess`. There is no separate "public/redacted" patient
shape — a caller reaching a profile at all (self, or a consulted doctor) is authorized to see its full
non-clinical content; clinical data is never on this table.

### 3.3 `GET /patients/{id}` access algorithm (service-resolved)

1. Load target `patient_profiles` by `public_id` (path), `WHERE deleted_at IS NULL`. If none →
   `404 PatientProfileNotFound`.
2. If `target.user_id === caller.user_id` → **authorized (self)**; return.
3. Else resolve the caller's own `doctor_profiles.id` by `user_id` (`WHERE deleted_at IS NULL`) via the
   `doctors` service. If the caller has no doctor profile → `404 PatientProfileNotFound` (cross-owner,
   **not** `403`).
4. Probe the relationship: `consultationRelationshipPort.hasRelationship(callerDoctorId, target.id,
   PROFILE_ACCESS_STATUSES)`. If `false` → `404 PatientProfileNotFound`.
5. Otherwise **authorized (consulted doctor)**; return the profile.

`PROFILE_ACCESS_STATUSES = ['booked','waiting','in_progress','completed']` — a real care relationship
(excludes `cancelled`/`no_show`), letting a doctor view the profile of a patient they are about to see
(§9 flags this vs the records-access set for confirmation).

### 3.4 `GET /patients/{id}/records` (access here; listing in US5)

This route's **access rule** is fixed here; the record listing, DTO, and audit-on-read live in the
`records` module (US5).
- **Self:** if `{id}` resolves to the caller's own profile → authorized; delegate to
  `recordsPort.listForPatient({ patientId, cursor, limit })` scoped to `patient_id = self`.
- **Doctor:** authorized only for records where the caller is the **assigned** doctor — record access is
  stricter than profile access (a record exists only for a `completed` consultation; US5 scopes
  `WHERE patient_id = ? AND doctor_id = callerDoctorId`). Cross-owner → `404`.
- **Every record read is audited** to `audit_logs` (US5, CLAUDE.md §15, medical-records.md §6).

Until US5 lands, the route is wired with the access guard above and returns from the `recordsPort`; if
the port is not yet registered the endpoint is not mounted (see [Open questions](#9-open-questions)).

### 3.5 Status & error codes per endpoint

| Endpoint | Codes |
|---|---|
| GET `/patients/me` | `200` · `401` · `404 PatientProfileNotFound` |
| PATCH `/patients/me` | `200` · `400` validation / `InvalidTimezone` / `TimezoneRequired` / `InvalidDateOfBirth` · `401` |
| GET `/patients/{id}` | `200` · `401` · `404 PatientProfileNotFound` (also for cross-owner) |
| GET `/patients/{id}/records` | `200` · `401` · `404 PatientProfileNotFound` (also for cross-owner) |

---

## 4. Business rules (unit-test each)

1. **Lazy upsert on first `PATCH /patients/me`.** If the caller has no non-deleted profile, `PATCH`
   **creates** one (returns `200`, not `201`, per the contract) from the request fields; if a profile
   exists, `PATCH` updates it in place. `GET /patients/me` before any create returns
   `404 PatientProfileNotFound` (PRD #3).
2. **`timezone` is required at creation.** On the create branch, a valid `timezone` must be present —
   from the request body, else seeded from a JWT tz claim when present. If neither yields a valid IANA
   zone → `400 TimezoneRequired`. On the update branch `timezone` is optional (an existing row already
   has one); if supplied it must be a valid IANA zone (`400 InvalidTimezone`).
3. **One profile per user (DB-enforced).** The create path relies on
   `uq_patient_profiles_user_id (WHERE deleted_at IS NULL)`; a unique-violation from a concurrent
   lazy-create is caught and resolved by re-reading the now-existing row and applying the update — never
   surfaced as a `500`.
4. **Self-or-consulted-doctor access to `GET /patients/{id}`.** Authorized iff the caller is the profile
   owner, **or** the caller owns a doctor profile that has a consultation with the target patient in a
   `PROFILE_ACCESS_STATUSES` state (verified by the relationship port — a real query, never a role claim).
5. **Cross-owner access returns `404`, not `403`.** Any unauthorized `GET /patients/{id}` (or
   `/records`) — a patient reading another patient, or a doctor with no relationship — returns
   `404 PatientProfileNotFound`. A `403` would leak that the profile exists (`rbac-ownership-guard`).
6. **Patients never write clinical fields.** `PatientUpdateDto` exposes only profile fields (allergies,
   chronic conditions, demographics, tz); there is no path from this module to a `medical_records`
   clinical field. Clinical writes are the assigned doctor's, in the `records` module (US5).
7. **Immutable/privileged fields are never client-writable.** `userId`, `publicId`, `id`, and timestamps
   are stripped by the whitelist; a client-supplied value is ignored, never applied.
8. **`dateOfBirth` sanity.** If supplied, `dateOfBirth` must be a valid date and not in the future →
   else `400 InvalidDateOfBirth`.
9. **Ownership from the token only.** The acting user is the verified JWT subject; `patientId`/`userId`
   in any body or header is never consulted for authorization (CLAUDE.md §14).

---

## 5. Error codes

Stable `AppError` instances (CLAUDE.md §5.9, `app/patients/errors.ts`); `code` = the name.

| ErrorName | HTTP | When |
|---|---|---|
| `PatientProfileNotFound` | 404 | `GET /patients/me` before first upsert; `GET /patients/{id}`(`/records`) not found **or** cross-owner (self-or-consulted-doctor check fails) |
| `TimezoneRequired` | 400 | Create branch of `PATCH /patients/me` with no valid `timezone` (body or JWT claim) |
| `InvalidTimezone` | 400 | `timezone` supplied but not a valid IANA zone |
| `InvalidDateOfBirth` | 400 | `dateOfBirth` invalid or in the future |

Shared/bootstrap errors also apply: `ValidationError` (400, `validateBody`), `NotAuthenticated`
(401, `authenticate`). Every response uses the envelope
`{ success:false, error:{ code, message, correlationId } }`.

---

## 6. Security

- **Auth** — RS256 user JWT verified locally (Identity public key); the acting user is the verified JWT
  subject. `X-User-Id` and any client-supplied identity are never trusted (CLAUDE.md §14–15).
- **Ownership (deny-by-default)** — `/patients/me` resolves ownership by `user_id` from the JWT.
  `/patients/{id}` and `/patients/{id}/records` resolve ownership server-side via a scoped query
  (self, or the consulted/assigned-doctor relationship); a failing check returns **`404`, not `403`**
  (`rbac-ownership-guard`).
- **No admin clinical path** — the `patients` surface exposes only non-clinical profile data. There is no
  admin route to another patient's profile in this module; admins never reach clinical notes anywhere
  (medical-records.md §5).
- **Audited access** — record reads via `GET /patients/{id}/records` are audited in US5 (ids/context
  only, never clinical content or PII; audit-write failure fails the access — medical-records.md §6).
- **No PII in logs** — profile fields (DOB, allergies, chronic conditions) are PII and must never be
  logged (CLAUDE.md §8); correlation id + ids only.
- **Validation** — every body through `validateBody(PatientUpdateDto)` with whitelist (strips unknown
  keys so `userId`/`publicId` can never be injected).

---

## 7. The consulted-patient access seam (shared query)

The doctor↔consulted-patient relationship is needed by **`patients`** (profile access, US4) and, in a
stricter form, by **`records`** (record access, US5). It reads the `consultations` table, which this
module never queries directly. It is modelled as a narrow **port** so `patients` does not import
`consultations` internals, so build order is decoupled, and so unit tests can inject a stub.

**Port (defined in `app/patients/types.ts`, registered by the `consultations` module):**
```ts
// app/patients/types.ts
export interface ConsultationRelationshipPort {
  // True iff the doctor has >= 1 consultation with the patient in one of `statuses`.
  hasRelationship(
    doctorId: number,
    patientId: number,
    statuses: ConsultationStatus[],
  ): Promise<boolean>;
}
```
- **DI:** token `CONSULTATION_RELATIONSHIP_PORT` (`lib/di/tokens.ts`); the `consultations` service is
  registered as the implementation in `container.ts`. `patients` depends on the token, never on the
  concrete class (CLAUDE.md §3 — cross-module via services).
- **Implementation (consultations repository):** an existence probe, index-backed by
  `idx_consultations_doctor_id_patient_id` (§2.2):
  ```sql
  SELECT 1 FROM consultations
   WHERE doctor_id = :doctorId AND patient_id = :patientId
     AND status = ANY(:statuses)
   LIMIT 1;
  ```
  Returns a boolean; no clinical data crosses the seam — only the existence of a relationship.
- **Status sets (caller-supplied, so one query serves both callers):**
  - `patients` profile access → `['booked','waiting','in_progress','completed']` (care relationship).
  - `records` access (US5) → `['completed']` only (a record exists only for a completed consultation).

**Record listing seam (US5):** analogously, `RecordsPort.listForPatient({ patientId, cursor, limit })`
under token `RECORDS_PORT`, implemented by the `records` module; `patients` delegates `GET
/patients/{id}/records` to it after the access check. Until US5 registers it the route is not mounted.

---

## 8. Out of scope (this module / US4)

- **Consultation booking & lifecycle** — `POST /consultations`, status transitions, waiting room,
  calendar, join/start/complete/no-show → `consultations` module (US4, sibling).
- **Medical-record CRUD, amendments, attachments, and the record listing itself** — the `records` module
  (US5). This spec fixes only the patient-side access rule + delegation seam for
  `GET /patients/{id}/records`.
- **Identity account state / verified-email gating** — owned by Identity; Care reads `status` from the
  JWT (booking's email-verified gate is enforced in `consultations`, not here).
- Platform-altitude concerns (capacity, deployment, NFR/SLO, cross-service data ownership) — see the hub
  (`../vcare-hub/`) and CLAUDE.md §19.

---

## 9. Open questions

1. **`user_id` numeric vs JWT `sub` (UUID).** As in the `doctors` spec: the contract's `Patient.userId`
   is `int64` and `patient_profiles.user_id` is `BIGINT`, but the JWT `sub` is Identity's public UUID.
   Care needs a stable numeric Identity user id to store/match. This spec assumes a numeric Identity user
   id is available from the verified token (in addition to the UUID `sub`); a human must confirm the
   token shape rather than have the spec invent it. (Shared cross-module issue — resolve once.)
2. **`PROFILE_ACCESS_STATUSES` for `GET /patients/{id}`.** `rbac-ownership-guard` describes doctor→patient
   access via a **completed** consultation. This spec widens profile-only access to the care-relationship
   set (`booked|waiting|in_progress|completed`) so a doctor can prepare for an upcoming visit, while
   keeping **record** access at `completed` only. Confirm this split is acceptable, or restrict profile
   access to `completed` too.
3. **`consultations` build order within US4.** The relationship index (§2.2) and port implementation live
   with `consultations`. If `patients` is built first, the port is stubbed and `GET /patients/{id}`'s
   doctor branch is covered by unit tests against the stub; confirm the intended US4 build order so the
   integration test (real relationship) is scheduled after `consultations` lands.
4. **Contract idempotency annotation on `PATCH /patients/me`.** CLAUDE.md §10 runs the idempotency
   middleware on all writes, but the contract documents no `Idempotency-Key` parameter on `/patients/me`.
   Spec runs the non-strict middleware and treats the missing annotation as a doc gap — confirm whether
   the contract should add the optional parameter.

---

## 10. As-built

Implemented in `src/app/patients/` (US4), verified via `npx jest tests/unit/patients` (24 unit
tests, all §4 business rules). Repo mid-parallel-build, so the module wires itself and defers the
container/route edits to the reconciler (see `docs/patients/tasks.md` "Deferred wiring").

- **Migration:** `src/migrations/20260728001010_create_patient_profiles.ts` — `patient_profiles`
  with partial unique `uq_patient_profiles_user_id (WHERE deleted_at IS NULL)`,
  `uq_patient_profiles_public_id`, soft-delete, `timezone` carrying no default.
- **Skeleton:** `entity/patient-profile.entity.ts`, `enums.ts`
  (`PROFILE_ACCESS_STATUSES` / `RECORD_ACCESS_STATUSES`), `errors.ts`, `types.ts`, `tokens.ts`,
  `dto/patient-update.dto.ts`, `dto/patient-response.dto.ts`,
  `repository/patient-profile.repository.ts`, `service/patient.service.ts`,
  `controller/patient.controller.ts`, `routes.ts`, `register.ts`.
- **Ports (defined here, bound elsewhere):** `ConsultationRelationshipPort`
  (`CONSULTATION_RELATIONSHIP_PORT`) — **bound by `consultations`/US4**; `RecordsPort`
  (`RECORDS_PORT`) — **bound by `records`/US5**; `GET /patients/{id}/records` returns `501`
  (`RecordsListingNotImplemented`) after the access check until US5 binds it.
- **Decision:** `hasRelationship(doctorId, …)` receives the caller's **Identity `user_id`** as
  `doctorId` (not `doctor_profiles.id`) so `patients` needs no `doctors`-module dependency; the
  US4 impl resolves `doctor_profiles.id` internally. Diverges from §3.3 step 3's phrasing — the
  role gate stays (`role === 'doctor'`), the relationship remains a real query via the port.
- **Deferred:** reconciler mounts `/patients` + calls `registerPatients(container)`; US4/US5 bind
  the ports; the integration suite (`tests/integration/patients.integration.test.ts`) is skipped
  until then.
