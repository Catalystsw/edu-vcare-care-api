---
title: "Schedules module — Spec (self-service schedule config · US3)"
owner: care-team
service: care-service
module: schedules
status: approved
diataxis: reference
last_verified: 2026-07-29
tags: [module, schedules, working-hours, exceptions, consultation-types, spec]
related:
  - brainstorm
  - ../prd/phase-1
  - ../architecture/scheduling-and-slots
  - ../architecture/data-model
  - ../doctors/spec
  - ../../contracts/openapi.yaml
---

# Schedules — Spec (US3 · self-service half)

> **Contract is the source of truth.** This spec mirrors the `schedule` tag of
> [`contracts/openapi.yaml`](../../contracts/openapi.yaml) (`GET/PUT /doctors/me/working-hours`,
> `GET/POST/DELETE /doctors/me/exceptions(/{id})`, `GET/POST/PATCH /doctors/me/consultation-types(/{id})`).
> On any divergence the contract wins and the gap is recorded under [Open questions](#8-open-questions).
> **Slot computation, discovery search, and booking are OUT OF SCOPE** — those are the other US3 half and
> US4; see [`../architecture/scheduling-and-slots.md`](../architecture/scheduling-and-slots.md).

---

## 1. Overview

The `schedules` module owns a doctor's **self-service schedule configuration**: the recurring weekly
availability template, date-specific overrides, and the named consultation offerings. These three tables
are the **inputs** to availability (`WorkingHours − ScheduleExceptions − booked Consultations`, sliced by a
consultation type's `duration_minutes`) — this module **never computes or stores slots** (CLAUDE.md §7,
§13; ADR 0001).

**Owns (tables):** `working_hours`, `schedule_exceptions`, `consultation_types`.

**Key principles**
- **Everything is owned by the doctor.** Every row hangs off `doctor_id → doctor_profiles(id)`; ownership
  is the caller **owning that profile**, resolved server-side from the JWT `user_id` (PRD #1). No profile
  ⇒ `404`; cross-owner access to an addressed row (`{id}`) ⇒ `404`, never `403` (CLAUDE.md §15).
- **DB invariants over app checks.** `weekday BETWEEN 0 AND 6`, `end_time > start_time`,
  `chk_schedule_exceptions_shape`, `duration_minutes > 0`, `price >= 0` are DB CHECKs; the service maps a
  violation to a `400`, and validates the same rules up-front for a friendly message.
- **Wall-clock, doctor-tz.** `working_hours`/`schedule_exceptions` store `TIME`/`DATE` interpreted in the
  doctor's `timezone` (authoritative on `doctor_profiles`); no `TIMESTAMPTZ` instants live here.
- **Duration & price live on the type, not globally** (CLAUDE.md §13.4). `currency` is sourced from the
  **profile** (`doctor_profiles.currency`), not stored on `consultation_types`.
- **PUT working-hours is a full weekly replace** — a single transaction wipes the doctor's rows and inserts
  the submitted set (all-or-nothing; CLAUDE.md §8).
- **External addressing by `public_id` (UUID)** for the resources the contract addresses by `{id}` (PRD #8).

**Dependencies**
- `doctors` module (US1) — `doctor_profiles` is the owning row and the source of `timezone`/`currency`.
  Ownership resolution reuses the same "load my profile by JWT `user_id`" seam as `../doctors/spec.md`.
- `lib/auth` (`authenticate`), `lib/idempotency`, `lib/validation`, `lib/http` (`sendSuccess`,
  `sendPaginated`), `pkg/utils/time.ts` (TIME/DATE validation helpers) — all in place.
- **Consumed later by** the slot-computation half of US3 (reads these three tables) and booking (US4).

---

## 2. Database schema

Raw-SQL knex migration (CLAUDE.md §7, `write-migration` skill). Append-only; every index comments the
query path it serves. `TIMESTAMPTZ` UTC for audit columns; wall-clock schedule inputs are `TIME`/`DATE`
interpreted in the doctor's tz. Every FK is named `fk_<table>_<col>` + a covering `idx_`. No default on
critical columns (`type`, `weekday`, times, `duration_minutes`, `price`) — the service supplies them.

### 2.1 `working_hours`
Recurring weekly template, in the doctor's tz. Multiple rows per weekday are permitted (split shifts, e.g.
a morning and an afternoon block).

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external id — surfaced as `WorkingHour.id` (see [OQ #1](#8-open-questions)) |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `weekday` | `SMALLINT NOT NULL` | `chk_working_hours_weekday CHECK (weekday BETWEEN 0 AND 6)` — 0 = Sunday |
| `start_time` | `TIME NOT NULL` | wall-clock in the doctor's tz |
| `end_time` | `TIME NOT NULL` | `chk_working_hours_time_order CHECK (end_time > start_time)` |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

**Indexes / constraints**
- `fk_working_hours_doctor_id` — `FOREIGN KEY (doctor_id) REFERENCES doctor_profiles(id)`.
- `idx_working_hours_doctor_id_weekday` — composite `(doctor_id, weekday)` → covers the FK and the
  availability read "this doctor's hours for weekday N" (equality then equality; the slot builder scans a
  doctor's whole week, one indexed read).
- `uq_working_hours_public_id` — unique `(public_id)`.

### 2.2 `schedule_exceptions`
Date-specific overrides: a `day_off` zeroes a day; `custom_hours` replaces that day's window.

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external id — addressed by `DELETE /exceptions/{id}` (see [OQ #1](#8-open-questions)) |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `date` | `DATE NOT NULL` | in the doctor's tz |
| `type` | `VARCHAR(16) NOT NULL` | `chk_schedule_exceptions_type CHECK (type IN ('day_off','custom_hours'))` — matches `enums.ts` |
| `start_time` | `TIME NULL` | required when `custom_hours`, null when `day_off` |
| `end_time` | `TIME NULL` | required when `custom_hours`, null when `day_off` |
| `reason` | `VARCHAR(200) NULL` | |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

**Indexes / constraints**
- `fk_schedule_exceptions_doctor_id` — `FOREIGN KEY (doctor_id) REFERENCES doctor_profiles(id)`.
- `idx_schedule_exceptions_doctor_id_date` — composite `(doctor_id, date)` → the availability window read
  ("this doctor's exceptions in `[from, to)`", equality then range) and the owner's paginated list.
- `uq_schedule_exceptions_public_id` — unique `(public_id)`.
- **Table CHECK `chk_schedule_exceptions_shape`** — makes `type` self-consistent (a column CHECK cannot):
  ```sql
  CHECK ( (type = 'custom_hours' AND start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time)
       OR (type = 'day_off'      AND start_time IS NULL     AND end_time IS NULL) )
  ```
  `custom_hours` ⇒ both times present and ordered; `day_off` ⇒ neither. DB is the arbiter of shape.

### 2.3 `consultation_types`
Named offerings; **duration (slot size) and price live here.** Currency comes from the profile.

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external id — addressed by `PATCH /consultation-types/{id}` |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `name` | `VARCHAR(120) NOT NULL` | |
| `duration_minutes` | `INT NOT NULL` | `chk_consultation_types_duration CHECK (duration_minutes > 0)` — the slot slice size |
| `price` | `INT NOT NULL` | `chk_consultation_types_price CHECK (price >= 0)` — **minor units** (currency from the profile) |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete — retire a type without breaking `consultations.type_id` (see [OQ #3](#8-open-questions)) |

**Indexes / constraints**
- `fk_consultation_types_doctor_id` — `FOREIGN KEY (doctor_id) REFERENCES doctor_profiles(id)`.
- `idx_consultation_types_doctor_id` — `(doctor_id) WHERE deleted_at IS NULL` → covers the FK and the
  owner's "list my active types" read (and the type-picker on the booking page).
- `uq_consultation_types_public_id` — unique `(public_id)`.

> All three tables' `doctor_id` is an in-database FK to `doctor_profiles` (same service, so a real FK,
> unlike the cross-service `user_id`). No overlap-exclusion constraint on `working_hours` — intra-weekday
> overlap is an app-level validation (rule 3), not a DB invariant (unlike `consultations`).

---

## 3. API contract

Base path `/api`. Every endpoint requires a valid **user** access token (RS256, verified locally against
Identity's public key). Ownership on `/doctors/me/*` = the caller **owns the `doctor_profile`**, resolved
server-side by `user_id` from the JWT; a caller without a profile gets `404 DoctorProfileNotFound`.
Controllers return DTOs, never entities. Envelope per CLAUDE.md §16.

| # | Method | Path | Auth | Idempotency | Body DTO | Success | Response |
|---|---|---|---|---|---|---|---|
| 1 | GET | `/doctors/me/working-hours` | profile owner | — | — | `200` | `WorkingHoursListResponse` (array, unpaginated) |
| 2 | PUT | `/doctors/me/working-hours` | profile owner | middleware on (header optional) | `WorkingHoursReplaceDto` | `200` | `WorkingHoursListResponse` |
| 3 | GET | `/doctors/me/exceptions` | profile owner | — | — | `200` | `ScheduleExceptionListResponse` (**cursor-paginated**) |
| 4 | POST | `/doctors/me/exceptions` | profile owner | middleware on (header optional) | `ScheduleExceptionCreateDto` | `201` | `ScheduleExceptionResponse` |
| 5 | DELETE | `/doctors/me/exceptions/{id}` | profile owner | middleware on (header optional) | — | `204` | (no body) |
| 6 | GET | `/doctors/me/consultation-types` | profile owner | — | — | `200` | `ConsultationTypeListResponse` (array, unpaginated) |
| 7 | POST | `/doctors/me/consultation-types` | profile owner | middleware on (header optional) | `ConsultationTypeCreateDto` | `201` | `ConsultationTypeResponse` |
| 8 | PATCH | `/doctors/me/consultation-types/{id}` | profile owner | middleware on (header optional) | `ConsultationTypeUpdateDto` | `200` | `ConsultationTypeResponse` |

Idempotency uses `idempotency()` (non-strict; CLAUDE.md §10) on every write; the `Idempotency-Key` header
is optional. Strict mode is reserved for booking/reschedule/cancel and is **not** used here. Per the
contract, `{id}` is the resource **`public_id` (UUID)** (PRD #8).

**Pagination (contract-driven):** only `GET /doctors/me/exceptions` is cursor-paginated (params `cursor`,
`limit`; `meta` returned via `sendPaginated`, ordered `date` then `created_at`). `working-hours` and
`consultation-types` return **full bounded arrays** with no `meta` — the contract defines them that way
(see [OQ #2](#8-open-questions)); both are naturally small (≤ ~14 hour-blocks, a handful of types).

### 3.1 Request DTOs (`class-validator`, via `validateBody`)

**`WorkingHourItemDto`** (element of the replace)
- `weekday: number` — `@IsInt() @Min(0) @Max(6)` (0 = Sunday)
- `startTime: string` — `@Matches(/^([01]\d|2[0-3]):[0-5]\d$/)` (24-h `HH:MM`, doctor-tz wall clock)
- `endTime: string` — same regex; **cross-field** `endTime > startTime` enforced in the service (rule 2)

**`WorkingHoursReplaceDto`** — `PUT /doctors/me/working-hours`
- `workingHours: WorkingHourItemDto[]` — `@IsArray() @ValidateNested({each:true}) @Type(() => WorkingHourItemDto)`
  — may be **empty** (clears the week); `@ArrayMaxSize(50)` guards abuse.

**`ScheduleExceptionCreateDto`** — `POST /doctors/me/exceptions`
- `date: string` — `@IsDateString()` / `@Matches(/^\d{4}-\d{2}-\d{2}$/)` (calendar date, doctor-tz)
- `type: ExceptionType` — `@IsEnum(ExceptionType)` (`day_off | custom_hours`)
- `startTime?: string | null` — `@IsOptional() @Matches(HH:MM)`
- `endTime?: string | null` — `@IsOptional() @Matches(HH:MM)`
- `reason?: string | null` — `@IsOptional() @IsString() @MaxLength(200)`
- **Shape (cross-field, rule 4):** `custom_hours` ⇒ both times present + `endTime > startTime`; `day_off` ⇒
  neither time present. Enforced in the service **and** by `chk_schedule_exceptions_shape`.

**`ConsultationTypeCreateDto`** — `POST /doctors/me/consultation-types`
- `name: string` — `@IsString() @IsNotEmpty() @MaxLength(120)`
- `durationMinutes: number` — `@IsInt() @Min(1)` (slot slice size)
- `price: number` — `@IsInt() @Min(0)` (minor units)

**`ConsultationTypeUpdateDto`** — `PATCH /doctors/me/consultation-types/{id}` (partial; ≥ 1 field required)
- `name?`, `durationMinutes?`, `price?` — same rules, each `@IsOptional()`. `doctorId`/`publicId`/`id`
  are not fields (whitelist strips unknown keys).

### 3.2 Response DTOs (plain class, static `from(entity)`; controllers return DTOs)

- **`WorkingHourDto`** → `{ id: uuid(public_id), weekday, startTime, endTime }`
- **`ScheduleExceptionDto`** → `{ id: uuid(public_id), date, type, startTime|null, endTime|null, reason|null }`
- **`ConsultationTypeDto`** → `{ id: uuid(public_id), name, durationMinutes, price }` (minor units; currency
  from the profile, not repeated per type — matches the contract's `ConsultationType`)

List shapes: `WorkingHoursListResponse`/`ConsultationTypeListResponse` = `{ success, data: [...] }`;
`ScheduleExceptionListResponse` = `{ success, data: [...], meta: { nextCursor, hasMore, count } }`.

### 3.3 Status & error codes per endpoint

| Endpoint | Codes |
|---|---|
| GET `/doctors/me/working-hours` | `200` · `401` · `404 DoctorProfileNotFound` |
| PUT `/doctors/me/working-hours` | `200` · `400 InvalidWorkingHours`/validation · `401` · `404 DoctorProfileNotFound` |
| GET `/doctors/me/exceptions` | `200` · `401` · `404 DoctorProfileNotFound` |
| POST `/doctors/me/exceptions` | `201` · `400 InvalidScheduleException`/validation · `401` · `404 DoctorProfileNotFound` |
| DELETE `/doctors/me/exceptions/{id}` | `204` · `401` · `404 ScheduleExceptionNotFound` |
| GET `/doctors/me/consultation-types` | `200` · `401` · `404 DoctorProfileNotFound` |
| POST `/doctors/me/consultation-types` | `201` · `400`/validation · `401` · `404 DoctorProfileNotFound` |
| PATCH `/doctors/me/consultation-types/{id}` | `200` · `400`/validation · `401` · `404 ConsultationTypeNotFound` |

---

## 4. Business rules (unit-test each)

1. **Ownership on every route.** The service loads the caller's profile by JWT `user_id`; if none ⇒
   `404 DoctorProfileNotFound`. Every row read/written is scoped to that `doctor_id`. For addressed rows
   (`{id}`), a row belonging to another doctor is treated as not found ⇒ `404` (never `403`; CLAUDE.md §15).
   There is no way to configure another doctor's schedule.
2. **Working-hours weekday range + time order.** Each item requires `weekday ∈ [0,6]` and
   `endTime > startTime`; violations ⇒ `400 InvalidWorkingHours`. Enforced by `chk_working_hours_weekday`
   and `chk_working_hours_time_order` as the DB backstop.
3. **No overlapping blocks on the same weekday.** Within one `PUT`, two blocks on the same `weekday` may
   not overlap (touching endpoints, e.g. `09:00–12:00` + `12:00–17:00`, are allowed). App-level validation
   (there is no DB exclusion constraint on `working_hours`) ⇒ `400 InvalidWorkingHours` on overlap.
4. **Exception shape.** `custom_hours` requires both `startTime` and `endTime` with `endTime > startTime`;
   `day_off` requires neither. Violations ⇒ `400 InvalidScheduleException`. Enforced by
   `chk_schedule_exceptions_shape` as the DB backstop.
5. **PUT working-hours is a full, transactional replace.** In one service-owned `trx`: delete all the
   doctor's existing `working_hours`, then insert the submitted set; commit together or roll back together.
   An empty `workingHours` array clears the week. A retry (same `Idempotency-Key`) returns the cached result;
   without a key, the replace is naturally idempotent (same input ⇒ same end state).
6. **Consultation-type duration > 0 and price ≥ 0.** `durationMinutes ≥ 1`, `price ≥ 0` (minor units);
   violations ⇒ `400`. Enforced by `chk_consultation_types_duration` / `chk_consultation_types_price`.
   Duration is the slot slice size for later availability (CLAUDE.md §13.4); price is charged at booking and
   **snapshotted onto the consultation** (US4, ADR 0005) so a later edit never rewrites a past booking.
7. **Exceptions delete is soft on ownership, hard on the row.** `DELETE /exceptions/{id}` removes the row
   only if it belongs to the caller; otherwise `404 ScheduleExceptionNotFound`. (Schedule exceptions carry
   no `deleted_at` — a removed override is simply gone; it is not a soft-deleted profile/record.)
8. **Consultation-type update is owner-scoped + partial.** `PATCH` mutates only the supplied fields of a
   type the caller owns (`404 ConsultationTypeNotFound` otherwise); `verificationStatus`-style privileged
   fields do not exist on the DTO.
9. **Wall-clock only, doctor-tz.** `startTime`/`endTime`/`date` are interpreted in `doctor_profiles.timezone`
   at slot-computation time; this module stores them verbatim as `TIME`/`DATE` and never converts to an
   instant (no `TIMESTAMPTZ` on schedule inputs).
10. **A schedule change should invalidate cached availability.** On any write here, the doctor's cached
    availability windows are invalidated (CLAUDE.md §11; the cache is populated by the slot half of US3).
    Caching is an optimization, never a correctness dependency.

---

## 5. Error codes

Stable `AppError` instances (CLAUDE.md §5.9, `app/schedules/errors.ts`). `code` = the name; status as shown.

| ErrorName | HTTP | When |
|---|---|---|
| `DoctorProfileNotFound` | 404 | Any `/doctors/me/*` when the caller owns no profile |
| `InvalidWorkingHours` | 400 | Weekday out of range, `endTime ≤ startTime`, or overlapping blocks on a weekday |
| `InvalidScheduleException` | 400 | Shape violation (`custom_hours` missing/mis-ordered times; `day_off` with times) |
| `ScheduleExceptionNotFound` | 404 | `DELETE /exceptions/{id}` for a missing or non-owned row |
| `ConsultationTypeNotFound` | 404 | `PATCH /consultation-types/{id}` for a missing or non-owned row |

Shared/bootstrap errors also apply: `ValidationError` (400, `validateBody`), `NotAuthenticated` (401,
`authenticate`). Every response uses the envelope `{ success:false, error:{ code, message, correlationId } }`.

---

## 6. Security

- **Auth** — RS256 user JWT verified locally (Identity public key); the acting user is the verified JWT
  subject. `X-User-Id` and any client-supplied identity are **never** trusted (CLAUDE.md §14–15).
- **Ownership (deny-by-default)** — resolved server-side by `user_id → doctor_profiles`. Addressed rows
  (`{id}`) are re-scoped to the caller's `doctor_id`; cross-owner access returns `404`, not `403`.
- **Whitelist validation** — every body through `validateBody(Dto)` with whitelist (unknown keys stripped),
  so privileged/foreign fields (`doctorId`, `publicId`, `verificationStatus`) can never be injected.
- **No RBAC role gate** — like `../doctors/spec.md`, `/doctors/me/*` guards on **profile ownership**, not a
  `doctor` role claim (a `pending` applicant is still role `patient`). No admin path in this module.
- **Rate limiting** — these are authenticated, owner-scoped, low-abuse writes (not a public surface like
  search), so only the global limiter applies; no per-endpoint public limiter is required.
- **No PII/clinical data in logs** (CLAUDE.md §8) — schedule config is non-clinical; still, log ids/context
  only, never full row bodies.

---

## 7. Out of scope (this module / this slice)

- **Slot computation & discovery** — `GET /doctors/{id}/slots`, the availability algorithm,
  `GET /doctors` search, Case-2 name hydration → the other US3 half (extends `doctors` + a slots service).
- **Booking / consultations lifecycle** — `POST /consultations`, the overlap exclusion constraint,
  duration/price snapshotting → **US4**.
- **Admin verification & suspension**, `verification_status` transitions → **US2**.
- Platform-altitude concerns (capacity, deployment, NFR/SLO, the video provider, payments) — see the hub
  (`../vcare-hub/`) and CLAUDE.md §19.

---

## 8. Open questions

1. **No `public_id` on `working_hours`/`schedule_exceptions` in `data-model.md`, but the contract exposes
   `id: uuid` for both** (and `DELETE /exceptions/{id}` requires external addressing). This spec adds
   `public_id UUID` to both tables (required to satisfy the contract + PRD #8) and flags the `data-model.md`
   omission for reconciliation. For `working_hours` — a **full-replace** resource with no per-row endpoint —
   the exposed `id` is display-only; a human should confirm whether to keep it (add the column, as specced)
   or drop `WorkingHour.id` from the contract.
2. **List pagination mismatch.** CLAUDE.md §9 says all lists are cursor-paginated, but the contract defines
   `working-hours` and `consultation-types` as **unpaginated arrays** (only `exceptions` has `meta`). The
   contract wins here (both lists are naturally bounded per doctor). Confirm this is intentional.
3. **`consultation_types` soft-delete + no DELETE endpoint.** The task specifies soft-delete, but
   `data-model.md` lists `consultation_types` without `deleted_at`, CLAUDE.md §4 scopes soft-delete to
   "profiles + records", and the contract exposes **no DELETE** for consultation types (only GET/POST/PATCH).
   This spec includes `deleted_at` (to retire a type without breaking `consultations.type_id`) but no delete
   endpoint — so nothing sets it in Phase 1. Confirm whether to (a) keep the column for future retire, (b)
   add a `DELETE /consultation-types/{id}` to the contract, or (c) drop soft-delete to match `data-model.md`.
4. **No `Idempotency-Key` parameter on any schedule write in the contract**, vs CLAUDE.md §10 (middleware on
   all writes). This spec runs the non-strict middleware on all writes and treats the missing OpenAPI
   annotation as a documentation gap (same as `../doctors/spec.md` OQ #3). Confirm whether the contract
   should add the `IdempotencyKey` parameter to these operations.

---

## 9. As-built

Implemented under `src/app/schedules/` per CLAUDE.md §5 (entity/ dto/ repository/ service/ controller/
routes.ts enums.ts errors.ts types.ts tokens.ts register.ts). Migrations:
`20260728002010_create_working_hours`, `20260728002011_create_schedule_exceptions`,
`20260728002012_create_consultation_types`.

- **ScheduleService** owns ownership resolution (via `DoctorsService.getProfileByUserId`), the
  transactional PUT full-replace, and shape/overlap validation; DB CHECK violations (pg 23514) map to
  the friendly 400s. Consumer reads for the US3 slot half: `getWorkingHours(doctorId)`,
  `getExceptions(doctorId,{from,to},page?)`, `getConsultationType(doctorId, idOrPublicId)`,
  `listConsultationTypes(doctorId)`.
- Times surface as `HH:MM` (repo trims the `HH:MM:SS` pg TIME); dates as `YYYY-MM-DD`.
- Tests: `tests/unit/schedules/schedule.service.test.ts` (38 unit tests, all §4 rules) +
  `tests/integration/schedules.integration.test.ts` (real HTTP).

**DEFERRED WIRING** (not done here — this module does not edit `src/routes.ts` or `src/lib/di/*`): the
central reconciler must call `registerSchedules(container)` AFTER `registerDoctors(container)` and mount
`schedulesRoutes` at `/doctors/me`.
