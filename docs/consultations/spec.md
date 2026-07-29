---
title: "Consultations module — Spec (booking & lifecycle · US4)"
owner: care-team
service: care-service
module: consultations
status: approved
diataxis: reference
last_verified: 2026-07-29
tags: [module, consultations, booking, lifecycle, exclusion-constraint, idempotency, spec]
related:
  - brainstorm
  - ../prd/phase-1
  - ../architecture/consultations-lifecycle
  - ../architecture/scheduling-and-slots
  - ../architecture/data-model
  - ../architecture/integration-and-resilience
  - ../adr/0002-overlap-exclusion-constraint
  - ../adr/0005-consultation-price-snapshot
  - ../adr/0009-doctor-supplied-meeting-link
  - ../identity-client/spec
  - ../doctors/spec
  - ../../contracts/openapi.yaml
---

# Consultations — Spec (booking & lifecycle · US4)

> **Contract is the source of truth.** This spec mirrors the `consultations` tag of
> [`contracts/openapi.yaml`](../../contracts/openapi.yaml); on any divergence the contract wins and the
> gap is recorded under [Open questions](#8-open-questions).
> Platform-altitude concerns (capacity, deployment, NFR/SLO) live in the hub (`../vcare-hub/`); this spec
> covers only Care's `consultations` internals and links up.

---

## 1. Overview

The `consultations` module owns **the booking and its full lifecycle** — the core of the marketplace and
the single most safety-critical table in Care. A verified-email patient books a video consultation with an
eligible doctor; both parties drive it through a state machine to `completed`, which unlocks the clinical
record (owned by the `records` module).

**Owns (tables):** `consultations` (carries the overlap invariant).

**Key principles**
- **Non-overlap is a DB invariant, never an app check** — a `btree_gist` exclusion constraint
  (`excl_consultations_no_overlap`) is the sole arbiter; the app catches `23P01` and maps it to
  `409 SlotUnavailable` (ADR 0002, CLAUDE.md §7, §13.1). An app-level "check then insert" races and is
  forbidden as the arbiter.
- **Booking is transactional + strict-idempotent** — the `strict` `Idempotency-Key` stops *duplicate
  submits*; the exclusion constraint stops *distinct concurrent* bookings; together = no double-book
  (CLAUDE.md §13.5, §10).
- **Money + duration + patient tz are snapshotted at booking** (`price_amount`, `currency`,
  `duration_minutes`, `patient_timezone`) so a later `consultation_types`/profile edit never rewrites a
  past booking's terms (ADR 0005). These columns are **write-once** and never recomputed.
- **Lifecycle is a guarded state machine** — `booked → waiting → in_progress → completed`;
  `cancelled`/`no_show` are terminal + immutable (CLAUDE.md §13.9). Each edge has a distinct actor + guard.
- **Care hosts no video** — the assigned doctor supplies a `meeting_url`; Care stores and **gates** it to
  the session window, never validates or hosts it (ADR 0009).
- **Access is deny-by-default and participant-scoped** — a non-participant sees `404`, not `403`
  (CLAUDE.md §15). Ownership is resolved server-side from the verified JWT; `X-User-Id` is never trusted.
- **External addressing by `public_id` (UUID)**; numeric ids are internal only (PRD #8).

**Dependencies**
- **schedules** (US3): `consultation_types` (duration + price snapshot source), `working_hours` +
  `schedule_exceptions` (booking-guard working-hours check in the doctor tz — see
  [scheduling-and-slots.md](../architecture/scheduling-and-slots.md)).
- **doctors** (US1/US3): `doctor_profiles` — eligibility (`verification_status='verified'` +
  `is_accepting_patients`), `timezone` (authoritative for schedule math), `currency` (snapshot source).
- **patients** (US4 sibling): `patient_profiles` — patient `timezone`, lazily upserted, required at
  booking (PRD #3).
- **lib/identity-client** (US2): Case 2 batch hydration (`hydrateUsers`) of the counterparty name for list
  views — **degrade, never fail** (booking and reads never break when Identity is down).
- **lib** infra: `authenticate`, `idempotency({strict:true})`, `validateBody`, `sendSuccess`/
  `sendPaginated`, `knex` transactions, `redis` (availability-cache invalidation on every write),
  `pkg/utils/time` (DST-safe tz helpers — never raw offset math).

---

## 2. Database schema

Raw-SQL knex migration (CLAUDE.md §7, `write-migration` skill). Append-only; every index comments its
query path. Requires the `btree_gist` + `pgcrypto` extensions — already enabled by
`20260723000000_enable_extensions.ts` (must precede this migration). `TIMESTAMPTZ` UTC throughout; money
`INT` minor units; no default on the critical `status` column (set explicitly by the service). Mirrors
[data-model.md § `consultations`](../architecture/data-model.md).

### 2.1 `consultations`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external addressing (PRD #8) |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `patient_id` | `BIGINT NOT NULL` | FK → `patient_profiles(id)` |
| `type_id` | `BIGINT NOT NULL` | FK → `consultation_types(id)` |
| `starts_at` | `TIMESTAMPTZ NOT NULL` | UTC; future-only at insert |
| `ends_at` | `TIMESTAMPTZ NOT NULL` | `chk_consultations_time_order CHECK (ends_at > starts_at)`; = `starts_at + duration_minutes` |
| `duration_minutes` | `INT NOT NULL` | `chk_consultations_duration_minutes CHECK (duration_minutes > 0)`; **snapshot** of the type's duration (gives `ends_at` provenance) — ADR 0005 |
| `price_amount` | `INT NOT NULL` | `chk_consultations_price_amount CHECK (price_amount >= 0)`; **snapshot** of the type's price, **minor units** — ADR 0005 |
| `currency` | `VARCHAR(3) NOT NULL` | **snapshot** of the doctor's currency (ISO 4217) — ADR 0005 |
| `status` | `VARCHAR(16) NOT NULL` | `chk_consultations_status CHECK (status IN ('booked','waiting','in_progress','completed','cancelled','no_show'))`; **no default** |
| `complaint_text` | `TEXT NULL` | patient's chief complaint at booking |
| `patient_timezone` | `VARCHAR(64) NOT NULL` | **snapshot** of the patient's IANA tz at booking |
| `meeting_url` | `TEXT NULL` | **doctor-supplied** video link; surfaced on `join` within the session window — ADR 0009 |
| `joined_at` | `TIMESTAMPTZ NULL` | set on first `join` |
| `cancel_reason` | `VARCHAR(200) NULL` | set on `cancel` |
| `cancelled_by` | `BIGINT NULL` | Identity `user_id` who cancelled |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

> No soft-delete: a consultation is never hard/soft deleted — its lifecycle terminates in `cancelled`/
> `no_show`/`completed` (audit-relevant history stays). This differs from profiles/records.

**Indexes / constraints**
- `uq_consultations_public_id` — unique `(public_id)` → external-id lookup (`GET /consultations/{id}`,
  every PATCH by public id).
- `fk_consultations_doctor_id` → `REFERENCES doctor_profiles(id)`, covered by
  `idx_consultations_doctor_id_starts_at` — composite `(doctor_id, starts_at)` (**equality then range**).
  Serves: the **availability read** ("this doctor's active bookings in `[from,to)`" — the slot-computation
  hot path), the **doctor calendar** (`/calendar` date-range), and the **waiting-room** doctor filter.
- `fk_consultations_patient_id` → `REFERENCES patient_profiles(id)`, covered by
  `idx_consultations_patient_id` — the "list my consultations as a patient" path (no N+1).
- `fk_consultations_type_id` → `REFERENCES consultation_types(id)`, covered by
  `idx_consultations_type_id` — covers the FK for referential-integrity checks.
- **`excl_consultations_no_overlap`** — the core safety invariant (ADR 0002), added via raw SQL after the
  table:

  ```sql
  ALTER TABLE consultations
    ADD CONSTRAINT excl_consultations_no_overlap
    EXCLUDE USING gist (
      doctor_id WITH =,
      tstzrange(starts_at, ends_at) WITH &&
    )
    WHERE (status IN ('booked','waiting','in_progress'));
  ```

  The partial `WHERE` scopes it to **active** states, so a `cancelled`/`no_show`/`completed` row never
  blocks a new booking in the same window. A concurrent double-book (or a reschedule into a taken window)
  raises `23P01`, which the service maps to `409 SlotUnavailable`. **The constraint predicate and the
  app's `ACTIVE_STATUSES` set must stay in lockstep** — changing the lifecycle states means revisiting the
  `WHERE` clause (ADR 0002 ⚠️).

> `status` carries **no DB default** (CLAUDE.md §7 — critical column). The service inserts `'booked'`
> explicitly. `starts_at`/`ends_at` have no defaults; the service computes both.

---

## 3. API contract

Base path `/api`. All endpoints require a valid **user** access token (RS256, verified locally against
Identity's public key — no per-request Identity call). The acting user is the verified JWT `user_id`
(numeric Identity id; `AccessTokenClaims.user_id`) with `role`/`status` claims; `X-User-Id` and any
client-supplied identity are **never** trusted (CLAUDE.md §14). Controllers return DTOs, never entities.
Envelope per CLAUDE.md §16.

**Role/ownership model** — the acting user is resolved to their `patient_profiles.id` and/or their
`doctor_profiles.id` server-side. A consultation's **participants** are its `patient_id` (owner) and its
`doctor_id`'s owning user (the assigned doctor). Admins (`role='admin'`) are unrestricted on cancel/
reschedule (PRD #4) but are otherwise not participants. See the `rbac-ownership-guard` skill.

| # | Method | Path | Auth / who | Idempotency | Body DTO | Success | Response DTO |
|---|---|---|---|---|---|---|---|
| 1 | POST | `/consultations` | patient, verified email | **strict** (header required) | `ConsultationCreateDto` | `201` | `ConsultationResponseDto` |
| 2 | GET | `/consultations` | patient or doctor (own) | — | — (query) | `200` | `ConsultationListResponseDto` (cursor) |
| 3 | GET | `/consultations/waiting-room` | doctor | — | — | `200` | `ConsultationListResponseDto` (cursor) |
| 4 | GET | `/consultations/calendar` | doctor | — | — (query) | `200` | `ConsultationListResponseDto` (cursor) |
| 5 | GET | `/consultations/{id}` | participant only | — | — | `200` | `ConsultationResponseDto` |
| 6 | PATCH | `/consultations/{id}/reschedule` | participant / admin | **strict** (header required) | `RescheduleRequestDto` | `200` | `ConsultationResponseDto` |
| 7 | PATCH | `/consultations/{id}/cancel` | participant / admin | **strict** (header required) | `CancelRequestDto` | `200` | `ConsultationResponseDto` |
| 8 | PATCH | `/consultations/{id}/meeting-link` | assigned doctor | non-strict (all writes) | `MeetingLinkUpdateDto` | `200` | `ConsultationResponseDto` |
| 9 | PATCH | `/consultations/{id}/join` | participant | non-strict (all writes) | — | `200` | `ConsultationResponseDto` |
| 10 | PATCH | `/consultations/{id}/start` | assigned doctor | non-strict (all writes) | — | `200` | `ConsultationResponseDto` |
| 11 | PATCH | `/consultations/{id}/complete` | assigned doctor | non-strict (all writes) | — | `200` | `ConsultationResponseDto` |
| 12 | PATCH | `/consultations/{id}/no-show` | assigned doctor / admin | non-strict (all writes) | `NoShowRequestDto` (optional) | `200` | `ConsultationResponseDto` |

`Idempotency-Key` is **required** (400 if missing, CLAUDE.md §10 `strict:true`) on booking, reschedule,
and cancel — the money-critical / slot-critical writes. Lifecycle transitions (join/start/complete/
no-show/meeting-link) run the non-strict middleware (header optional). Lists (#2, #3, #4) are
**cursor-paginated** (CLAUDE.md §9): `cursor`, `limit` (default 20, max 100), `sortBy`, `sortOrder`;
`sortBy` is enforced against a per-endpoint allow-list (PRD #6).

### 3.1 Request DTOs (`class-validator`, via `validateBody`)

**`ConsultationCreateDto`** — `POST /consultations`
- `doctorId: string` — `@IsUUID('4')` — `doctor_profiles.public_id`
- `typeId: string` — `@IsUUID('4')` — `consultation_types.public_id`; duration + price derive from it
- `startsAt: string` — `@IsISO8601()` — UTC instant; future-only, ≤ 60-day horizon (enforced in service)
- `complaintText?: string | null` — `@IsOptional() @IsString() @MaxLength(2000)`

**`RescheduleRequestDto`** — `PATCH /consultations/{id}/reschedule`
- `startsAt: string` — `@IsISO8601()` — new UTC start; duration stays the booking snapshot, so
  `ends_at = startsAt + duration_minutes`

**`CancelRequestDto`** — `PATCH /consultations/{id}/cancel`
- `reason: string` — `@IsString() @IsNotEmpty() @MaxLength(200)`

**`MeetingLinkUpdateDto`** — `PATCH /consultations/{id}/meeting-link`
- `meetingUrl: string` — `@IsUrl()` — doctor-supplied conferencing link (opaque to Care)

**`NoShowRequestDto`** — `PATCH /consultations/{id}/no-show` (body optional)
- `note?: string` — `@IsOptional() @IsString() @MaxLength(200)`

### 3.2 List query params

- **`GET /consultations`** — `status?` (∈ `ConsultationStatus`), `role?` (`patient` | `doctor`, default
  `patient`), plus cursor params. `role` selects whether the caller lists as the consultation's patient
  or its assigned doctor; the service resolves the matching profile id and filters on it.
  `sortBy` allow-list: `created_at` (default), `starts_at`.
- **`GET /consultations/waiting-room`** — no filters; returns the caller-doctor's `status='waiting'`
  consultations, `starts_at asc`.
- **`GET /consultations/calendar`** — `from` (date, required), `to` (date, required); returns the
  caller-doctor's consultations with `starts_at ∈ [from, to)`, all non-terminal + terminal, `starts_at
  asc`. Reject `400` if `to <= from` or the range exceeds a sane bound (e.g. 62 days).

### 3.3 Response DTOs

**`ConsultationDto`** (`ConsultationResponseDto.data`, static `from(entity)`) — mirrors the contract
`Consultation` schema exactly:
```
{ id: uuid (public_id), doctorId: uuid (doctor_profiles.public_id),
  patientId: uuid (patient_profiles.public_id), typeId: uuid (consultation_types.public_id),
  startsAt, endsAt, status, complaintText|null, patientTimezone,
  durationMinutes: int, priceAmount: int (minor units), currency,
  meetingUrl: string|null, joinedAt: date-time|null, cancelReason|null,
  cancelledBy: int64|null (Identity user_id), createdAt }
```
- **`meetingUrl` is gated** — it is populated in the response **only** when the caller is inside the
  session window on a `join` (or reads it back while inside the window); outside the window the field is
  `null` even if a link is stored (rule 8). All other fields are unconditional to a participant.
- Lists wrap `ConsultationDto[]` in `{ success, data, meta:{ nextCursor, hasMore, count } }` via
  `sendPaginated`.

### 3.4 Status & error codes per endpoint

| Endpoint | Codes |
|---|---|
| POST `/consultations` | `201` · `400` validation / missing `Idempotency-Key` · `401` · `403 DoctorNotEligible`/`EmailNotVerified` · `409 SlotUnavailable` · `422 RuleViolation`/`PatientTimezoneRequired` |
| GET `/consultations` | `200` · `400` (bad `sortBy`) · `401` |
| GET `/consultations/waiting-room` | `200` · `401` · `403` (caller owns no doctor profile) |
| GET `/consultations/calendar` | `200` · `400` (bad range) · `401` · `403` (no doctor profile) |
| GET `/consultations/{id}` | `200` · `401` · `404 ConsultationNotFound` (incl. non-participant) |
| PATCH `…/reschedule` | `200` · `400` · `401` · `404` · `409 SlotUnavailable` · `422 OutsidePolicyWindow`/`InvalidTransition`/`RuleViolation` |
| PATCH `…/cancel` | `200` · `400` · `401` · `404` · `422 OutsidePolicyWindow`/`InvalidTransition` |
| PATCH `…/meeting-link` | `200` · `400` · `401` · `403 Forbidden` (not the assigned doctor) · `404` |
| PATCH `…/join` | `200` · `401` · `404` · `422 OutsideSessionWindow`/`InvalidTransition` |
| PATCH `…/start` | `200` · `401` · `403` (not assigned doctor) · `404` · `422 InvalidTransition` |
| PATCH `…/complete` | `200` · `401` · `403` (not assigned doctor) · `404` · `422 InvalidTransition` |
| PATCH `…/no-show` | `200` · `401` · `403` (not assigned doctor/admin) · `404` · `422 NoShowTooEarly`/`InvalidTransition` |

**Non-participant access returns `404`, not `403`** (CLAUDE.md §15) — a caller who is neither the patient
nor the assigned doctor (nor an admin, where admin applies) cannot distinguish "doesn't exist" from "not
yours". `403` is used only where the caller *is* a participant but lacks the specific role for that
action (e.g. the patient calling `start`/`meeting-link`, which are assigned-doctor-only).

---

## 4. Business rules (unit-test each — CLAUDE.md §13)

### 4.1 Booking (`POST /consultations`)
1. **Non-overlap is enforced by the DB, never the app** (§13.1). The service inserts inside a transaction
   and catches `23P01` from `excl_consultations_no_overlap`, mapping it to `409 SlotUnavailable`. There is
   **no** authoritative app-level overlap pre-check; any advisory read is not the arbiter.
2. **Doctor eligibility** (§13.6): the doctor profile must be `verification_status='verified'` **and**
   `is_accepting_patients=true` **and** `deleted_at IS NULL` — else `403 DoctorNotEligible`.
3. **Patient verified email** (§13.8): the JWT `status` must indicate a verified/active account (`status
   == 'active'`) — else `403 EmailNotVerified`. Read from the verified token, never re-checked over the
   network.
4. **No past, 60-day horizon** (§13.3): `starts_at` must be strictly in the future and `≤ now + 60 days`
   (env `BOOKING_HORIZON_DAYS`, default 60) — else `422 RuleViolation`. "Now" and the horizon are
   evaluated in the **doctor's** tz via `pkg/utils/time`.
5. **Inside working hours in the doctor tz** (§13.2): `[starts_at, ends_at)` must fall entirely within the
   doctor's effective availability for that date — `working_hours` for the weekday, minus a `day_off`
   exception, or replaced by a `custom_hours` exception — all interpreted in `doctor_profiles.timezone`.
   Outside working hours → `422 RuleViolation`. (Availability inputs come from the `schedules` module; the
   booking guard re-uses the same computation the slot endpoint uses.)
6. **Duration + price + currency + patient tz are snapshotted** (§13.4, ADR 0005): `duration_minutes` and
   `price_amount` are copied from the `consultation_type` **as it stands at booking**; `currency` from the
   doctor profile; `patient_timezone` from the patient profile. `ends_at = starts_at + duration_minutes`.
   These four columns are write-once — never recomputed on later reads or on reschedule.
7. **Patient profile + timezone** (PRD #3): the patient profile is resolved (lazily upserted) for the
   acting user; if it carries no `timezone` and none can be seeded from a JWT tz claim, booking fails with
   `422 PatientTimezoneRequired` (no default tz is invented).
8. **Transactional + strict-idempotent** (§13.5, §10): the endpoint is `idempotency({strict:true})` — a
   missing `Idempotency-Key` is `400`; a retried key returns the stored `201` without re-inserting. The
   insert + availability-cache invalidation for the doctor's window commit together or roll back together.
9. **Concurrency** (§13.1 + §13.5 together): two *distinct* requests targeting the same window both pass
   any advisory check and both `INSERT`; exactly one commits, the other gets `23P01 → 409`. A *duplicate*
   submit (same key) is absorbed by idempotency. Neither path double-books.

### 4.2 Lifecycle transitions
10. **State machine** (§13.9): only these edges are legal — `booked→waiting` (`join`),
    `waiting→in_progress` (`start`), `in_progress→completed` (`complete`); `any active → cancelled`
    (`cancel`), `active → no_show` (`no-show`); `reschedule` keeps the state (`booked`/`waiting`) and
    changes the time. Any other transition → `422 InvalidTransition`.
11. **Terminal immutability** (§13.9): `completed`, `cancelled`, `no_show` accept **no** further
    transition and no field mutation — every lifecycle PATCH on a terminal row → `422 InvalidTransition`.
12. **`join`** (`booked → waiting`): allowed **only within the session window** = `starts_at − 10min`
    through `ends_at` (PRD #4, env `SESSION_WINDOW_LEAD_MINUTES=10`); outside → `422 OutsideSessionWindow`.
    Sets `joined_at` (first join only) and returns the stored `meeting_url` in the response (rule 8).
13. **`start`** (`waiting → in_progress`): assigned doctor only (else `403`); source state must be
    `waiting` else `422 InvalidTransition`. (No session-window check — the error table above is
    authoritative: `start` gates on assigned-doctor + the `waiting→in_progress` edge only.)
14. **`complete`** (`in_progress → completed`): assigned doctor only; unlocks record creation (the
    `records` module gates `POST /consultations/{id}/record` on `status='completed'`).
15. **`no-show`** (`booked`/`waiting` → `no_show`): assigned doctor or admin; the source state must be
    `booked` or `waiting` (else `422 InvalidTransition`) — once the doctor has `start`ed the session
    (`in_progress`) the patient demonstrably showed, so `no_show` is no longer valid. Allowed **only
    after** `starts_at + grace` (PRD #4, env `NO_SHOW_GRACE_MINUTES=15`) — before that → `422
    NoShowTooEarly`. Prevents closing out a patient who is merely early.
16. **`meeting-link`** (set `meeting_url`): assigned doctor only (else `403`); allowed while the
    consultation is active (`booked`/`waiting`/`in_progress`), typically set when confirming ahead of the
    session. Care stores the opaque URL; it never validates or resolves it (ADR 0009).
17. **`reschedule`** (`participant` outside the policy window; admin unrestricted): re-runs **all** booking
    guards (future, horizon, working-hours-in-doctor-tz) for the new `starts_at`, recomputes `ends_at`
    from the **existing** duration snapshot, and re-checks overlap via the exclusion constraint (`23P01 →
    409`). It is transactional + `strict`-idempotent exactly like booking. Only `booked`/`waiting` rows
    are reschedulable (else `422 InvalidTransition`).
18. **`cancel`** (`any active → cancelled`): records `cancel_reason` + `cancelled_by`; transactional +
    `strict`-idempotent; invalidates the doctor's availability cache (the freed window becomes bookable —
    the constraint's partial `WHERE` already ignores `cancelled`).

### 4.3 The policy window (cancel / reschedule)
19. **Patients act only outside the policy window** (§13.10): default **2h** before `starts_at` (env
    `POLICY_WINDOW_HOURS=2`). A patient cancel/reschedule **inside** the window → `422 OutsidePolicyWindow`;
    the slot stays held.
20. **Admins are unrestricted** (§13.10, PRD #4): `role='admin'` bypasses the policy window entirely —
    used for the suspended-doctor cleanup flow (Case 3: future consultations are flagged for admin
    follow-up, then admin-cancelled/rescheduled; never auto-cancelled). Admin is **not** a participant, so
    admin access to a specific consultation is by explicit admin authority, not participant ownership.

### 4.4 Access & reads
21. **Participant-only detail** (§13.17): `GET /consultations/{id}` and all participant PATCHes resolve
    the caller's patient/doctor profile ids and match against the row; a non-participant (non-admin) gets
    `404 ConsultationNotFound`.
22. **List scoping** (§13.17, §13.21): `GET /consultations` returns only rows where the caller is the
    patient (`role=patient`) or the assigned doctor (`role=doctor`); `/waiting-room` and `/calendar` are
    the caller-doctor's rows only. All lists are cursor-paginated and index-backed.
23. **Counterparty hydration is degrade-never-fail** (Case 2): list views may attach the other party's
    display name via `IdentityClient.hydrateUsers(ids)`, batched (≤100) + Redis-cached; if Identity is
    down the name falls back to a placeholder and the list still returns prices/times/status. **A read or
    a booking never breaks because Identity is down.** (Surface note — see [Open questions](#8-open-questions):
    the contract's `Consultation` schema currently has no name field, so no hydrated name is emitted until
    the contract adds one.)
24. **Snapshot immutability**: `price_amount`, `currency`, `duration_minutes`, `patient_timezone` are
    never updated after insert — not by reschedule, not by any lifecycle PATCH. A later `consultation_types`
    price/duration edit does not touch existing rows (ADR 0005).
25. **Timestamps are UTC on the wire; presentation is localized** (§13.20): instants are stored + returned
    as `TIMESTAMPTZ`/ISO-8601 UTC; `patient_timezone` (and the doctor tz) drive display, never storage. All
    tz math uses `pkg/utils/time` (DST-safe) — never raw offset arithmetic.

---

## 5. Error codes

Stable `AppError` instances (CLAUDE.md §5.9, `app/consultations/errors.ts`). `code` = the name; status as
shown. Envelope: `{ success:false, error:{ code, message, correlationId } }`.

| ErrorName | HTTP | When |
|---|---|---|
| `SlotUnavailable` | 409 | Overlap on book/reschedule — `23P01` from `excl_consultations_no_overlap` |
| `DoctorNotEligible` | 403 | Booking a doctor who is not `verified` + `accepting` + non-deleted |
| `EmailNotVerified` | 403 | Acting patient's JWT `status` is not verified/active |
| `RuleViolation` | 422 | Booking in the past, beyond the 60-day horizon, or outside working hours |
| `PatientTimezoneRequired` | 422 | Booking when the patient profile has no tz and none can be seeded |
| `InvalidTransition` | 422 | A lifecycle PATCH not legal for the current state (incl. terminal immutability) |
| `OutsidePolicyWindow` | 422 | Patient cancel/reschedule inside the 2h policy window |
| `OutsideSessionWindow` | 422 | `join` outside `[starts_at − 10min, ends_at)` |
| `NoShowTooEarly` | 422 | `no-show` before `starts_at + grace` |
| `ConsultationNotFound` | 404 | Unknown id **or** caller is not a participant (cross-owner → 404, not 403) |
| `ConsultationTypeNotFound` | 422 | `typeId` unknown / not this doctor's / deleted (a booking precondition) |

Shared/bootstrap errors also apply: `ValidationError` (400, `validateBody` — includes missing strict
`Idempotency-Key`), `NotAuthenticated` (401, `authenticate`), `Forbidden` (403, `restrictTo` — patient
calling an assigned-doctor-only action, or a caller with no doctor profile hitting `/waiting-room`/
`/calendar`).

---

## 6. Security

- **Auth** — RS256 user JWT verified locally against Identity's public key (no per-request network call);
  the acting user is the verified `user_id` claim with `role`/`status`. `X-User-Id` and any client-
  supplied identity are **never** trusted (CLAUDE.md §14–15).
- **RBAC + ownership, deny-by-default** — every endpoint resolves participation/role server-side. Patient-
  only: booking. Assigned-doctor-only: `start`, `complete`, `meeting-link`. Participant: `join`, detail.
  Participant-or-admin: `cancel`, `reschedule`. Doctor-or-admin: `no-show`. Cross-owner access to a
  specific consultation returns **`404`** (`rbac-ownership-guard` skill).
- **Idempotency** — booking/reschedule/cancel are `idempotency({strict:true})` (client `Idempotency-Key`
  required); the exclusion constraint is the concurrency backstop. Together they satisfy §13.1 + §13.5.
- **Rate limiting** — `POST /consultations` (and reschedule) are abuse-prone slot-contention writes; apply
  the platform rate limiter (CLAUDE.md §14).
- **Meeting link** — `meeting_url` is opaque, doctor-supplied, and surfaced **only** within the session
  window (ADR 0009); it is **never logged** and never handed out outside the window.
- **No PII/clinical data in logs** (CLAUDE.md §8) — `complaint_text` and `meeting_url` are never logged;
  log ids + correlationId + context only. `correlationId` is propagated on the outbound Case 2 hydration
  call to Identity.
- **Validation** — every body through `validateBody(Dto)` with whitelist (strips unknown keys, so
  `status`, `priceAmount`, `cancelledBy`, etc. can never be injected by the client).
- **Env (zod, no defaults on secrets; time windows have safe non-secret defaults)** — `BOOKING_HORIZON_DAYS`
  (60), `SESSION_WINDOW_LEAD_MINUTES` (10), `NO_SHOW_GRACE_MINUTES` (15), `POLICY_WINDOW_HOURS` (2). All
  window math goes through `pkg/utils/time`, never inline ms/offset arithmetic (DST-unsafe).

---

## 7. Out of scope (this module)

- **Slot computation & the discovery/availability endpoints** (`GET /doctors/{id}/slots`, working-hours/
  exceptions/consultation-types CRUD) → `schedules`/`doctors` modules (US3). This module *consumes* their
  availability computation as a booking guard but does not own it.
- **The clinical record** — `POST /consultations/{id}/record`, `GET/PATCH /records/{id}`, amendments,
  attachments → `records` module (US5). Completing a consultation only *unlocks* record creation.
- **Patient profile CRUD** (`GET/PATCH /patients/me`) → `patients` module (US4 sibling); this spec only
  resolves/lazily-upserts the profile for booking.
- **Identity name hydration internals** (service-token flow, caching, retry policy) → `lib/identity-client`
  (US2); this module only calls `hydrateUsers` on list views.
- **Suspended-doctor orchestration** (Case 3 detection, admin follow-up flagging) → `admin`/
  `identity-client` (US2); this module only exposes the admin-unrestricted cancel/reschedule path it uses.
- **Video hosting / provider integration** — none (ADR 0009). Payments/refunds, notifications (async,
  never block a booking), and all platform-altitude concerns (capacity, deployment, NFR/SLO) — hub +
  CLAUDE.md §19.

---

## 8. Open questions

1. **List hydration surface (contract gap).** PRD US4 + the `identity-client` spec say consultation lists
   hydrate the counterparty's display name via Case 2, but the contract's `Consultation` schema exposes
   **no** name field. Contract wins → this spec emits no hydrated name. **A human must confirm** whether
   the contract should gain a field (e.g. `counterpartyName`, or `doctorName`/`patientName`) or whether
   hydration is display-layer only and not surfaced by this API.
2. **Patient-timezone-missing status code.** When the patient has no `timezone` and no JWT tz claim to
   seed it, this spec returns `422 PatientTimezoneRequired`. Confirm vs `400` (treat as a malformed
   precondition) — the contract lists `400` and `422` on `POST /consultations` without pinning this case.
3. **`cancelledBy` external shape.** The contract exposes `cancelledBy` as `int64` (Identity `user_id`),
   inconsistent with the platform's UUID-for-external-ids convention (PRD #8). Confirm this is intentional
   (an internal id leaking into an external DTO) or whether it should be omitted / mapped.
4. **`role` default on `GET /consultations`.** The contract marks `role` optional with enum
   `[patient, doctor]` but no default. This spec defaults to `patient`. Confirm, or make `role` required.
5. **Reschedule idempotency semantics.** A `strict` retried reschedule with the same key returns the
   stored result; but a *new* key rescheduling again is a fresh mutation. Confirm this matches the
   intended "one reschedule per key" model (consistent with booking).

---

## 9. As-built

**Implemented and mounted** (`src/routes.ts` mounts `consultationsRoutes` at `/consultations`; the
records module adds `POST /consultations/:id/record`). Full module skeleton under `src/app/consultations/`
(entity, DTOs, repository, service, controller, routes, enums, errors, types, config, `schedule-window.ts`,
and the `ConsultationRelationshipAdapter`). Migration `20260728003000_create_consultations.ts` ships the
snapshot columns, `status` CHECK, the `(doctor_id, starts_at)` + `(doctor_id, patient_id)` indexes, and
the `btree_gist` `excl_consultations_no_overlap` exclusion constraint (the sole non-overlap arbiter; 23P01→409).
- **Booking** is one transaction: eligibility + verified-email + working-hours-in-doctor-tz + no-past/60-day
  guards, snapshot of duration/price/currency/patient_tz, strict-idempotent; overlap → 409, rule → 422.
- **Lifecycle** join/start/complete + reschedule/cancel (policy window; admins unrestricted) + meeting-link
  (session-window gated); `no-show` restricted to `booked|waiting`; terminal states immutable.
- Exposed seams: `getBookedForDoctor` (discovery slots), `getForRecordAccess` (records), and
  `getFutureActiveForDoctor` (admin suspension follow-up, §13.7).
- **Tests:** 49 unit cases green (every §4 rule). Integration (`tests/integration/consultations.integration.test.ts`)
  — booking/overlap-409/lifecycle against real Postgres — is tracked in `tasks.md` as a near-term follow-up
  (it requires the live pg/redis stack; unit coverage plus the DB-enforced exclusion constraint hold today).
