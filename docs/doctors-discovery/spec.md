---
title: "Doctors module — Spec (discovery half: search, detail, slots)"
owner: care-team
service: care-service
module: doctors
status: approved
diataxis: reference
last_verified: 2026-07-28
tags: [module, doctors, discovery, search, slots, timezone, hydration, us3, spec]
related:
  - brainstorm
  - ../doctors/spec
  - ../prd/phase-1
  - ../architecture/discovery-search
  - ../architecture/scheduling-and-slots
  - ../architecture/data-model
  - ../identity-client/spec
  - ../adr/0001-slots-computed-not-stored
  - ../adr/0002-overlap-exclusion-constraint
  - ../adr/0003-degrade-vs-must-not-degrade-cross-service
  - ../../contracts/openapi.yaml
---

# Doctors — Spec (discovery half · US3)

> **Contract is the source of truth.** This spec mirrors the discovery slice of the `doctors` tag in
> [`contracts/openapi.yaml`](../../contracts/openapi.yaml) — `GET /doctors`, `GET /doctors/{id}`,
> `GET /doctors/{id}/slots`. On any divergence the contract wins and the gap is recorded under
> [Open questions](#8-open-questions).
> **This is the discovery EXTENSION of the `doctors` module** built in US1
> ([`../doctors/spec.md`](../doctors/spec.md)). It adds **no owned table** — the US1 `doctor_profiles`
> schema and DTOs were designed to carry it. Onboarding/self-service, admin verification/suspension, and
> booking are out of scope here (§7).

---

## 1. Overview

This slice makes verified doctors **discoverable and bookable-facing**: patients search the marketplace,
open a doctor's public profile, and read that doctor's **computed availability** for a consultation type.
It is a Tier-1 **hot path** with hard budgets — **search < 400 ms**, **two-week slot computation
< 300 ms** (CLAUDE.md §17) — so eligibility, indexing, batched hydration, and graceful degradation
dominate the design.

**Owns (tables):** none new. Extends the US1 `doctors` module; **reads** `doctor_profiles`,
`doctor_specialties`, `specialties` (US1), `working_hours`, `schedule_exceptions`, `consultation_types`
(US3 `schedules` module), and `consultations` (active bookings only, to subtract). Discovery never
writes.

**Key principles**
- **Eligibility is a SQL gate, not app code** (PRD #2, CLAUDE.md §13.6). Only
  `verification_status = 'verified' AND is_accepting_patients = true AND deleted_at IS NULL` doctors are
  discoverable — enforced in the query (`idx_doctor_profiles_verification_status`), so an ineligible
  doctor can never leak into a result page, a detail response, or a slots response. A suspended doctor
  (`verification_status = 'suspended'`, set by US2 Case 3) disappears from all three immediately.
- **Care's `verification_status` is the single source of search eligibility** (PRD #2). Identity's
  account `active`/`suspended` state is mirrored into `verification_status` via Case 1 (approve ⇒
  `verified`) and Case 3 (suspend ⇒ `suspended`); discovery therefore filters purely on Care-owned
  columns and issues **no Identity call to decide eligibility**.
- **Slots are never stored** (ADR 0001, `timezone-slot-computation` skill). Availability is computed per
  request as `WorkingHours − ScheduleExceptions − booked Consultations`, sliced by the consultation
  type's `duration_minutes`, in the **doctor's** tz, and rendered in the **patient's** tz. There is no
  `slots` table.
- **Names are borrowed, batched, and degrade** (Case 2, ADR 0003). The doctor's `display_name` lives in
  Identity; discovery hydrates it in **one batched** `IdentityClient.hydrateUsers` call per page (never
  per-row / no N+1 across services). If Identity is down, search still returns the full result set with
  a **placeholder** name — prices, specialties, and slots are unaffected and **booking never breaks**.
- **External addressing by `public_id` (UUID)** (PRD #8). All three routes address the doctor by
  `public_id`; the numeric `user_id` is **never** exposed on a public (`DoctorPublic`) shape.
- **Public + rate-limited.** All three routes are unauthenticated (`security: []`) and behind the
  public-search rate limiter (CLAUDE.md §15, §17); abuse returns `429`.

**Dependencies**
- `schedules` module (US3 sibling) — must exist first: discovery reads `working_hours`,
  `schedule_exceptions`, and `consultation_types` and reuses its slot-computation helpers if they land
  there (see [Open questions](#8-open-questions)).
- `lib/identity-client` ([`../identity-client/spec.md`](../identity-client/spec.md)) —
  `hydrateUsers(ids, correlationId)` (Case 2).
- `pkg/utils/time.ts` — **DST-safe** tz helpers (doctor-tz ↔ UTC ↔ patient-tz); never raw offset math.
- `lib/pagination` (cursor), `lib/validation` (`validateQuery`), `lib/http` (`sendPaginated`/
  `sendSuccess`), `lib/redis` (cached availability windows, short TTL), the public rate limiter.
- Optional `authenticate` (soft) on `/doctors/{id}/slots` to resolve the caller's patient tz when a
  session cookie is present (§3.3).

---

## 2. Database schema

**No new tables, no new migration.** Discovery is read-only over tables specified in US1
([`../doctors/spec.md` §2](../doctors/spec.md)) and the `schedules`/`consultations` tables in
[`../architecture/data-model.md`](../architecture/data-model.md). This section names only the **indexes
the discovery query paths rely on** — all already declared by their owning modules; discovery adds none.

| Query path (discovery) | Index it relies on | Owner |
|---|---|---|
| Eligibility gate on search/detail/slots (`verification_status='verified' … deleted_at IS NULL`) | `idx_doctor_profiles_verification_status` — partial `(verification_status) WHERE deleted_at IS NULL` | US1 doctors |
| Public-id lookup (detail/slots resolve `:id`) | `uq_doctor_profiles_public_id` | US1 doctors |
| Language filter (`languages @> ARRAY[:lang]`) | `idx_doctor_profiles_languages_gin` — GIN `(languages)` | US1 doctors |
| Specialty filter (`doctors in specialty X`) | `idx_doctor_specialties_specialty_id` (join) | US1 doctors |
| Fee-range filter + `sortBy=consultation_fee` | keyset over `consultation_fee` (+ `id` tiebreak); scan under the eligibility partial index | US1 doctors |
| `sortBy=years_experience` / default `created_at` | `consultation_fee` / `years_experience` / `created_at` are indexed sortable columns behind the allow-list | US1 doctors |
| Slot subtraction — "this doctor's active bookings in `[from,to)`" | `idx_consultations_doctor_id_starts_at` — `(doctor_id, starts_at)` (equality then range) | US4 consultations |
| Working-hours read for a weekday | `idx_working_hours_doctor_id_weekday` | US3 schedules |
| Exception read for a date range | `idx_schedule_exceptions_doctor_id_date` | US3 schedules |
| Consultation-type resolve (`typeId` → `duration_minutes`, must belong to doctor) | `idx_consultation_types_doctor_id` + `uq/idx` on `public_id` | US3 schedules |

> If a required index above is missing when discovery is built (e.g. `consultation_types.public_id` is
> only unique, not separately indexed), it is added in the owning module's migration, **append-only** —
> never a `SELECT *`, never an unindexed filter on a hot path (CLAUDE.md §7, §17). See
> [Open questions](#8-open-questions).

---

## 3. API contract

Base path `/api`. All three routes are **public** (`security: []`) and **rate-limited** (public-search
limiter → `429 TooManyRequests`). Controllers return DTOs, never entities; envelope per CLAUDE.md §16.
None is state-changing, so **no `Idempotency-Key`** applies. Only `GET /doctors` is **cursor-paginated**;
detail returns one object; slots returns a bounded computed set (≤ 2-week window) with descriptive meta,
not a cursor page.

| # | Method | Path | Auth | Paginated | Query DTO | Success | Response DTO |
|---|---|---|---|---|---|---|---|
| 1 | GET | `/doctors` | public (rate-limited) | cursor | `DoctorSearchQueryDto` | `200` | `DoctorSearchListResponseDto` |
| 2 | GET | `/doctors/{id}` | public (rate-limited) | — | — (path `public_id`) | `200` | `DoctorPublicResponseDto` |
| 3 | GET | `/doctors/{id}/slots` | public (rate-limited); soft-auth for patient tz | — | `SlotQueryDto` | `200` | `SlotListResponseDto` |

### 3.1 `GET /doctors` — search

**Query DTO — `DoctorSearchQueryDto`** (`validateQuery`, `class-validator` + `class-transformer`
coercion; unknown keys stripped by whitelist):

- `specialty?: string` — `@IsOptional() @IsString()` — specialty **slug** (joins
  `doctor_specialties`→`specialties`).
- `language?: string` — `@IsOptional() @IsString()` — a single ISO language code (`languages @>
  ARRAY[language]`).
- `minFee?: number` — `@IsOptional() @Type(()=>Number) @IsInt() @Min(0)` — minor units.
- `maxFee?: number` — `@IsOptional() @Type(()=>Number) @IsInt() @Min(0)` — minor units;
  `maxFee >= minFee` when both present, else `400 ValidationError`.
- `availableFrom?: string` — `@IsOptional() @IsDateString()` (`YYYY-MM-DD`) — **best-effort secondary**
  filter (PRD #5): only doctors with a bookable slot on/after this date. It must **never** block the
  < 400 ms budget; realized as a cheap post-filter over already-fetched eligible doctors and capped (see
  §4.3, [Open questions](#8-open-questions)).
- `cursor?: string` — opaque keyset cursor from `meta.nextCursor`.
- `limit?: number` — `@IsOptional() @Type(()=>Number) @IsInt() @Min(1) @Max(100)` — default `20`.
- `sortBy?: string` — default `created_at`; **allow-list only** (PRD #6): `∈ { created_at,
  consultation_fee, years_experience }`. Any other value → `400 InvalidSortField` (index-backed +
  injection-safe; the value never reaches SQL as free text — it maps to a fixed column identifier).
- `sortOrder?: 'asc' | 'desc'` — `@IsOptional() @IsIn(['asc','desc'])`, default `desc`.

**Response — `DoctorSearchListResponseDto`** (`sendPaginated`): `{ success:true, data:
DoctorPublicDto[], meta:{ nextCursor, hasMore, count } }`.

**`DoctorPublicDto`** (`static from(entity, specialties, displayName)`) — mirrors the contract
`DoctorPublic` (note: **no** `userId`, **no** `timezone`, **no** `isAcceptingPatients` — public shape):
```
{ id: uuid (public_id), displayName: string, headline, bio|null, yearsExperience,
  languages: string[], consultationFee: int (minor units), currency,
  specialties: Specialty[] }
```
`displayName` is the hydrated Identity name, or the placeholder on a hydration miss (§4.2).

### 3.2 `GET /doctors/{id}` — public detail

Path `id` = doctor `public_id` (UUID). Loads the doctor **only if eligible** (§4.1) — else
`404 DoctorNotFound` (a non-verified/suspended/soft-deleted doctor is indistinguishable from a
non-existent one; sensitive/cross-owner access returns 404 not 403, CLAUDE.md §15). Specialties loaded in
one query; the name hydrated via a single-id `hydrateUsers` (degrades to placeholder).
Response — `DoctorPublicResponseDto`: `{ success:true, data: DoctorPublicDto }`.

### 3.3 `GET /doctors/{id}/slots` — computed availability

Path `id` = doctor `public_id`. **Query DTO — `SlotQueryDto`** (all three **required** per contract):
- `from: string` — `@IsDateString()` (`YYYY-MM-DD`), interpreted as a calendar date in the **doctor's**
  tz.
- `to: string` — `@IsDateString()` (`YYYY-MM-DD`); the window is the half-open `[from, to)` in the
  doctor's tz.
- `typeId: string` — `@IsUUID('4')` — a `consultation_types.public_id`; its `duration_minutes` is the
  slice size. Must belong to **this** doctor, else `404 ConsultationTypeNotFound`.

**Window validation (before compute):**
- `to > from`, else `400 InvalidSlotWindow`.
- `(to − from) ≤ 14 days` (perf budget, §17 two-week ≤ 300 ms), else `400 InvalidSlotWindow`.
- **No past** — the effective lower bound is `max(from, now)` in the doctor's tz; a fully-past window
  yields an empty `data`.
- **60-day horizon** — the effective upper bound is `min(to, now + 60 days)`; nothing bookable beyond it.

**Response — `SlotListResponseDto`** (mirrors the contract `SlotListResponse`):
```
{ success:true,
  data: [ { startsAt: <UTC ISO-8601>, endsAt: <UTC ISO-8601> }, … ],   // UTC instants on the wire
  meta: { doctorTimezone: string, patientTimezone: string, typeId: uuid, durationMinutes: int } }
```
Instants are always UTC on the wire. `meta.patientTimezone` is the **rendering** tz label: if a valid
user session (cookie) resolves a `patient_profiles.timezone`, it is that; otherwise it falls back to the
doctor's tz (the route is public — an anonymous caller has no patient profile). See
[Open questions](#8-open-questions).

### 3.4 Status & error codes per endpoint

| Endpoint | Codes |
|---|---|
| GET `/doctors` | `200` · `400 ValidationError`/`InvalidSortField` · `429 TooManyRequests` |
| GET `/doctors/{id}` | `200` · `404 DoctorNotFound` · `429 TooManyRequests` |
| GET `/doctors/{id}/slots` | `200` · `400 ValidationError`/`InvalidSlotWindow` · `404 DoctorNotFound`/`ConsultationTypeNotFound` · `429 TooManyRequests` |

---

## 4. Business rules (unit-test each)

### 4.1 Eligibility filter (SQL, non-negotiable — PRD #2, §13.6)
1. **Search returns only eligible doctors.** The `WHERE` clause always includes
   `verification_status = 'verified' AND is_accepting_patients = true AND deleted_at IS NULL`, applied in
   SQL (never post-filtered in app code). *Unit:* a `pending`/`under_review`/`rejected`/`suspended`
   doctor, a `deleted_at IS NOT NULL` doctor, and an `is_accepting_patients = false` doctor each never
   appear in a result page.
2. **Detail and slots share the same gate.** `GET /doctors/{id}` and `/doctors/{id}/slots` resolve the
   doctor by `public_id` **and** the eligibility predicate; an ineligible doctor returns
   `404 DoctorNotFound` (not 403), identically for a non-existent id. *Unit:* a suspended doctor's detail
   and slots both 404.
3. **Eligibility uses only Care-owned columns.** No Identity call participates in the eligibility
   decision; an Identity outage never changes who is discoverable (only how names render, §4.2).

### 4.2 Hydration degrades, never fails (Case 2 — ADR 0003, §14)
4. **Batched, never per-row.** For a result page the service collects the distinct `user_id`s and calls
   `IdentityClient.hydrateUsers(ids, correlationId)` **once** (the client itself chunks at ≤ 100 and
   caches); there is never one Identity call per doctor. *Unit:* a 20-row page ⇒ exactly one
   `hydrateUsers` invocation with 20 (deduped) ids; 0 rows ⇒ 0 invocations.
5. **Placeholder on miss — search still succeeds.** `hydrateUsers` never throws (Case 2). Any id absent
   from the returned map renders `displayName = "Unavailable"` (the placeholder), while `headline`,
   `consultationFee`, `currency`, `languages`, and `specialties` are intact. *Unit:* `hydrateUsers`
   resolves to an empty map (Identity down) ⇒ the endpoint still returns `200` with the full row set and
   every `displayName` = placeholder. **Booking, prices, and slots are unaffected.**
6. **No N+1 across doctors for Care data either.** Specialties for the whole page are loaded in **one**
   `whereIn(doctor_id, [...])` query and grouped in memory; there is no per-doctor specialty query. Same
   for any per-doctor read on the page.

### 4.3 Filters, sort, pagination
7. **`sortBy` allow-list (PRD #6).** Only `created_at | consultation_fee | years_experience` are
   accepted; the validated value maps to a fixed, indexed column identifier (never interpolated as free
   text). An out-of-list value → `400 InvalidSortField`. *Unit:* `sortBy=password` (or any non-listed
   value) is rejected; each allowed value sorts by its column.
8. **Cursor keyset, never offset (CLAUDE.md §9).** Pagination is keyset over `(<sortColumn>, id)` with a
   stable `id` tiebreak; `limit + 1` is fetched to compute `hasMore`; `nextCursor` encodes the last row's
   sort key + id. *Unit:* two sequential pages are contiguous and non-overlapping; `hasMore=false` on the
   final page.
9. **Filters are index-backed and composable.** `specialty` (slug join), `language` (GIN `@>`),
   `minFee`/`maxFee` (range) combine in one query under the eligibility predicate — no `SELECT *`, no
   unindexed scan (CLAUDE.md §17). *Unit:* each filter narrows the set correctly; combined filters AND
   together.
10. **`availableFrom` is best-effort and budget-safe (PRD #5).** It is a secondary post-filter that must
    never push search past 400 ms: it is evaluated only over the current page's eligible doctors and is
    capped/short-circuited so a heavy availability computation never runs inline for the whole catalog. If
    honoring it fully would exceed the budget it degrades to "not applied" rather than slowing the page.
    (Firm semantics flagged in [Open questions](#8-open-questions).)

### 4.4 Slot computation correctness (ADR 0001, `timezone-slot-computation` skill)
The algorithm (§4.5) is the spec's core; each property below is a separate unit test with a fixed clock
and fixed tz fixtures.
11. **Timezone rendering — doctor tz math, patient tz display, UTC on the wire.** Working hours and
    exceptions (`TIME`/`DATE`) are interpreted in the doctor's `timezone`; the emitted `startsAt`/
    `endsAt` are correct **UTC** instants; `meta.patientTimezone` reflects the caller's tz (or the doctor
    tz fallback). *Unit:* a doctor in `Africa/Cairo` with `09:00–10:00` working hours yields
    `startsAt = 07:00Z` (or `06:00Z` under DST) — computed via `pkg/utils/time`, never raw offset math;
    **DST-safe** across a transition date.
12. **Exceptions subtract correctly.** A `day_off` exception zeroes that date entirely; a `custom_hours`
    exception **replaces** that date's window (the weekday template is ignored for that date). *Unit:* a
    `day_off` on a working weekday ⇒ no slots that day; a `custom_hours 13:00–15:00` overrides a
    `09:00–17:00` template.
13. **Booked consultations subtract.** Only **active** consultations (`status IN
    ('booked','waiting','in_progress')`) block time; `cancelled`/`no_show`/`completed` do not. A booking
    overlapping a candidate slot removes that slot. *Unit:* an active booking `10:00–10:30` removes the
    `10:00` slot; a `cancelled` booking in the same window does **not**.
14. **Duration slicing from the ConsultationType, never a global.** Each remaining free interval is sliced
    into consecutive, non-overlapping slots of `type.duration_minutes` starting at the interval start; a
    trailing remainder shorter than the duration is discarded. *Unit:* a `09:00–10:00` free window with a
    30-min type ⇒ `[09:00, 09:30)`; a 45-min type ⇒ `[09:00, 09:45)` only (the trailing 15 min drop).
15. **Past bound.** No slot starts before `now` (clamped in the doctor's tz); a fully-past `[from,to)`
    window ⇒ empty `data`. *Unit:* with `from` = today and `now` = 12:00, morning slots are absent.
16. **Horizon bound.** No slot beyond `now + 60 days`; a `to` past the horizon is truncated. *Unit:* a
    `to` 90 days out yields nothing after day 60.
17. **Window bound.** `(to − from) > 14 days` → `400 InvalidSlotWindow`; `to ≤ from` → `400
    InvalidSlotWindow` (protects the < 300 ms budget). *Unit:* a 15-day window is rejected.
18. **Type ownership.** `typeId` not belonging to the addressed doctor (or soft-context-absent) ⇒
    `404 ConsultationTypeNotFound`. *Unit:* another doctor's `typeId` 404s.
19. **No N+1 across the window.** Active bookings for the whole `[from,to)` are read once
    (`idx_consultations_doctor_id_starts_at`, range), working-hours/exceptions once each — never one query
    per day. Computed windows may be cached in Redis (short TTL, invalidated on booking/schedule change);
    a cache miss/failure recomputes from Postgres (cache is an optimization, never a correctness
    dependency).

### 4.5 The slot algorithm (precise)
For `GET /doctors/{id}/slots?from&to&typeId`:

```
INPUT:  doctorPublicId, from (date), to (date), typeId (uuid), now (UTC), callerPatientTz?
GATE:   load doctor by public_id WHERE eligible (§4.1); else 404 DoctorNotFound.
        load type by public_id WHERE doctor_id = doctor.id; else 404 ConsultationTypeNotFound.
        duration := type.duration_minutes ; dtz := doctor.timezone
VALIDATE window (doctor tz):
        if to <= from OR (to - from) > 14 days  -> 400 InvalidSlotWindow
        lowerLocal := max(startOfDay(from, dtz), now)            # no past
        upperLocal := min(startOfDay(to,   dtz), now + 60 days)  # 60-day horizon
        if lowerLocal >= upperLocal -> return { data: [], meta } # empty (all past / beyond horizon)
LOAD (batched, indexed — one query each):
        WH   := working_hours[doctor_id]                          # weekday -> [ (start_time,end_time) … ], split shifts kept
        EX   := schedule_exceptions[doctor_id] where date in [from,to)   # by date
        BK   := consultations[doctor_id] where status in ('booked','waiting','in_progress')
                                          and tstzrange(starts_at,ends_at) && [lowerLocal, upperLocal)
COMPUTE (all wall-clock math in dtz via pkg/utils/time — DST-safe):
        slots := []
        for each calendar DATE d in [from, to):                   # iterate days in doctor tz
            ex := EX[d]
            if ex is day_off:            windows := []                         # zero the day
            elif ex is custom_hours:     windows := [ (ex.start_time, ex.end_time) ]   # replace template
            else:                        windows := WH[weekday(d, dtz)]        # recurring template (may be split shifts)
            for (ws, we) in windows:
                intervalStart := toUtc(d, ws, dtz)                # DST-safe local->UTC
                intervalEnd   := toUtc(d, we, dtz)
                intervalStart := max(intervalStart, lowerLocal)   # clamp past
                intervalEnd   := min(intervalEnd,   upperLocal)   # clamp horizon
                # subtract active bookings overlapping this interval, yielding free sub-intervals
                for (fs, fe) in subtract(intervalEnd>intervalStart ? [intervalStart,intervalEnd] : [], overlapping(BK)):
                    # slice into consecutive duration-sized slots; drop a short trailing remainder
                    t := fs
                    while addMinutes(t, duration) <= fe:
                        slots.push({ startsAt: t.toISOStringUTC(), endsAt: addMinutes(t,duration).toISOStringUTC() })
                        t := addMinutes(t, duration)
        RETURN { data: slots (ascending startsAt),
                 meta: { doctorTimezone: dtz, patientTimezone: callerPatientTz ?? dtz,
                         typeId, durationMinutes: duration } }
```

Notes: `subtract(interval, bookings)` removes each active booking's `[starts_at, ends_at)` from the free
interval, producing zero or more free sub-intervals; slicing is contiguous from each sub-interval start,
so a slot is offered only if the full `duration` fits. All `toUtc`/`addMinutes`/`startOfDay`/`weekday`
go through `pkg/utils/time` (DST-safe, tz-aware) — **never** `Date.now() + n*3600*1000` or `+ offset`
(CLAUDE.md §8, the skill's anti-patterns).

---

## 5. Error codes

Stable `AppError` instances (CLAUDE.md §5.9, `app/doctors/errors.ts` — shared with the US1 onboarding
half; discovery adds the four below). `code` = the name; status as shown. Envelope
`{ success:false, error:{ code, message, correlationId } }`.

| ErrorName | HTTP | When |
|---|---|---|
| `DoctorNotFound` | 404 | Detail/slots `:id` resolves to no **eligible** doctor (non-existent, or not verified / not accepting / soft-deleted — sensitive access returns 404 not 403) |
| `ConsultationTypeNotFound` | 404 | Slots `typeId` is unknown or does not belong to the addressed doctor |
| `InvalidSlotWindow` | 400 | Slots `to ≤ from`, or the window exceeds 14 days |
| `InvalidSortField` | 400 | Search `sortBy` outside the allow-list (`created_at`/`consultation_fee`/`years_experience`) |

Shared/bootstrap errors also apply: `ValidationError` (400, `validateQuery`), `TooManyRequests` (429,
rate limiter). No `401`/`403` on these public routes. `hydrateUsers` failures are **not** surfaced as
errors (Case 2 degrades — §4.2); they are logged and rendered as a placeholder name.

---

## 6. Security

- **Public + rate-limited (CLAUDE.md §15, §17).** All three routes are unauthenticated (`security: []`)
  and behind the **public-search rate limiter** (Redis-counter, per-IP) — the abuse surface for scraping
  the marketplace and for the expensive slot computation. Exceeding the limit → `429 TooManyRequests`.
  The slots route is compute-heavy, so it is rate-limited independently of the list route.
- **Eligibility is the authorization boundary.** There is no per-user ownership on discovery (it is
  public data), but the eligibility predicate is a hard gate: ineligible doctors are invisible, and a
  sensitive/cross-owner miss returns **404, not 403** (CLAUDE.md §15). No `verification_status` other than
  `verified` is ever reachable through these routes.
- **No numeric identity leakage.** The `DoctorPublic` shape omits `user_id`; only the `public_id` UUID is
  exposed. Slots expose UTC instants and tz labels only.
- **Never trust client identity.** Nothing on these routes reads `X-User-Id` or a body user id. When a
  session cookie is present on `/doctors/{id}/slots`, the patient tz is resolved **server-side** from the
  verified JWT subject's `patient_profiles.timezone`; a client-supplied tz is not accepted (no such
  parameter exists in the contract).
- **Cross-service calls stay resilient (§14, ADR 0003).** Hydration goes through `IdentityClient` (2 s
  timeout, retry/backoff, correlation propagated); it **degrades, never fails** — an Identity outage must
  not take down public search. No service token or Identity URL is handled here; that lives once in
  `lib/identity-client`.
- **No PII/secret in logs (CLAUDE.md §8).** Hydrated names and any Identity token are never logged; a
  hydration miss is logged as a count/id-context event only.
- **Validation.** Every query through `validateQuery(Dto)` with whitelist (strips unknown keys); `sortBy`
  is mapped through a fixed allow-list to a column identifier, so no user input reaches SQL as free text
  (injection-safe, PRD #6).

---

## 7. Out of scope (this slice)

- **Onboarding & self-service** — `POST /doctors/apply`, `PATCH /doctors/me`, document upload/record,
  `GET /doctors/me/*` → US1 ([`../doctors/spec.md`](../doctors/spec.md)).
- **Admin verification & suspension** — the `verification_status` transitions that *make* a doctor
  eligible/ineligible (`under_review`/`verified`/`rejected`/`suspended`), Identity Cases 1 & 3 → US2
  (`admin` + `lib/identity-client`). Discovery only *reads* the resulting status.
- **The `schedules` module itself** — writing `working_hours`/`schedule_exceptions`/`consultation_types`
  (the discovery *inputs*) → US3 `schedules` module. Discovery reads them.
- **Booking and the overlap constraint** — `POST /consultations`, the `btree_gist`
  `excl_consultations_no_overlap` invariant, price/duration snapshot (ADR 0002/0005) → US4. Discovery
  reads active bookings to *subtract* them from availability but never writes a consultation and is never
  the arbiter of non-overlap.
- **Platform-altitude concerns** (authentication/account state → Identity; the video provider; capacity/
  deployment/NFR/SLO) — see the hub (`../vcare-hub/`) and CLAUDE.md §19. This doc links up.

---

## 8. Open questions

1. **`schedules` module ordering & shared slot helper.** Discovery depends on `working_hours`,
   `schedule_exceptions`, and `consultation_types` (the US3 `schedules` module) and on a tz-aware slot
   engine. **Confirm** the build order (schedules before discovery within US3) and **where the slot
   computation lives** — a shared `app/schedules/service` (or `pkg/`-adjacent) helper both discovery and
   US4 booking-validation call, versus duplicated logic. Spec assumes schedules lands first and exposes a
   reusable `computeAvailability(...)` the discovery service consumes.
2. **`consultation_types.public_id` index.** The data-model declares `public_id` on `consultation_types`
   but names only `idx_consultation_types_doctor_id`. The slots route resolves `typeId` (a `public_id`)
   scoped to the doctor; **confirm** a `uq_consultation_types_public_id` (or composite
   `(doctor_id, public_id)`) exists / is added in the `schedules` migration so the resolve is index-backed
   (no `SELECT *`, CLAUDE.md §7).
3. **Patient tz on a public slots route.** The contract marks `/doctors/{id}/slots` public yet its
   `meta.patientTimezone` implies a patient. Spec resolves the tz from the session cookie when present and
   falls back to the **doctor's** tz for anonymous callers (instants stay UTC regardless). **Confirm**
   this fallback, versus adding an optional `tz`/`patientTz` query param to the contract, or requiring
   auth on the slots route.
4. **`sortBy` "relevance".** `discovery-search.md` lists "relevance" as a sort option, but there is no
   indexed relevance column in Phase 1. Spec's allow-list is the three **indexed** columns
   (`created_at`/`consultation_fee`/`years_experience`) and **omits** relevance. **Confirm** relevance is
   deferred (needs a ranking signal / index) rather than shipped unbacked.
5. **`availableFrom` firm semantics (PRD #5).** Decision #5 makes it "best-effort/secondary, never blocks
   the < 400 ms budget." Spec models it as a capped page-local post-filter that degrades to "not applied"
   under budget pressure. **Confirm** the exact cap and the degrade behavior (silently drop the filter vs.
   annotate the response), since a naive full-catalog availability scan would blow the budget.
6. **Eligibility vs. a temporarily not-accepting verified doctor.** Spec applies the *full* eligibility
   predicate (incl. `is_accepting_patients = true`) to **detail and slots**, so a verified doctor who
   toggles `is_accepting_patients = false` 404s everywhere (consistent with search; `DoctorPublic` has no
   accepting flag to show). **Confirm** this, versus keeping detail viewable (verified + not deleted) with
   empty slots while not accepting.

---

## 9. As-built

_Empty — not yet implemented. Populate on `/develop` completion. Discovery extends the existing
`app/doctors/` module (new query DTOs, `DoctorPublicDto`/`SlotDto` response DTOs, read-repository
functions with `whereIn` batching, a `computeAvailability` consumer, controller methods + public
rate-limited routes) plus unit tests for every §4 rule (fixed-clock/tz fixtures for the slot
properties) and an integration test asserting search survives an Identity outage (Case 2)._
</content>
