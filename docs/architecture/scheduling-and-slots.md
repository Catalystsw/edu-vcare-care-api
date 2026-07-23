---
title: Care Service — Scheduling & Slots
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, scheduling, slots, timezone, booking, explanation]
related: [data-model, consultations-lifecycle, adr-0001, adr-0002]
---

# Scheduling & Slots

The two load-bearing ideas of the marketplace: **availability is computed, never stored**, and
**booking cannot double-book**. See the `timezone-slot-computation` skill for the implementation
playbook.

## 1. Why slots are not a table
Materialized slots rot: every working-hours edit, every day-off, every booking would have to fan out
and rewrite thousands of rows, and any missed write is a wrong answer shown to a patient. Instead the
system keeps only the **inputs** and derives availability on read. Decision + alternatives:
[ADR 0001](../adr/0001-slots-computed-not-stored.md).

## 2. The availability algorithm
For `GET /doctors/:id/slots?from=…&to=…&typeId=…`:

```
availability(doctor, [from,to), type) =
      WorkingHours(doctor)                      -- recurring weekly template, in the doctor's tz
    − ScheduleExceptions(doctor, dates)         -- day_off removes a day; custom_hours replaces it
    − booked Consultations(doctor, [from,to))   -- active states only (booked/waiting/in_progress)
   then sliced into contiguous windows of `type.duration_minutes`
```

Steps:
1. **Resolve the doctor's timezone** (`doctor_profiles.timezone`). All schedule math happens here —
   `working_hours` and `schedule_exceptions` store wall-clock `TIME`/`DATE` interpreted in this tz.
2. **Expand the window** day by day across `[from, to)`: start from the weekday's `working_hours`,
   then apply exceptions — a `day_off` zeroes the day, `custom_hours` replaces its window.
3. **Subtract active bookings** for the doctor in the range (single indexed read on
   `idx_consultations_doctor_id_starts_at`, `whereIn`/range — **never one query per day**).
4. **Slice** each remaining free interval into consecutive slots of `type.duration_minutes`
   (duration comes from the **ConsultationType**, not a global — CLAUDE.md §13.4).
5. **Render to the patient's timezone** (`patient_profiles.timezone`) for display. Instants stay UTC
   on the wire; only presentation is localized. All tz math uses the DST-safe helpers in
   `pkg/utils/time.ts` — never raw offset arithmetic.

### Horizon & past rules
- **No slot in the past** — the lower bound is clamped to "now" in the doctor's tz.
- **Horizon = 60 days** — requests beyond the horizon are truncated; nothing bookable further out.

## 3. Booking: transactional + idempotent + race-proof
`POST /consultations` must satisfy CLAUDE.md §13.1 and §13.5. Three mechanisms stack:

1. **Idempotency (duplicate submit):** the endpoint is `idempotency({strict:true})` — the client's
   `Idempotency-Key` is required. A retried submit returns the original result, so a double-tap or a
   network retry **never creates a second consultation**.
2. **Exclusion constraint (concurrent race):** two *different* requests aiming at the same window
   both pass any app-level pre-check, then both `INSERT`. The Postgres `btree_gist` exclusion
   constraint `excl_consultations_no_overlap` lets exactly one commit; the other gets `23P01`, which
   the service maps to **`409 SlotUnavailable`**. The app is never the arbiter of non-overlap.
   Decision: [ADR 0002](../adr/0002-overlap-exclusion-constraint.md).
3. **Transaction (all-or-nothing):** the service owns a `trx`; the consultation insert, any
   derived writes, and cache invalidation for the affected window commit together or roll back
   together.

### Booking guards (before the insert)
- Doctor must be **eligible**: `verified` + `active` + `is_accepting_patients` (§13.6).
- Patient must have a **verified email** (from the JWT `status`) (§13.8).
- `starts_at` must be **in the future** and inside the **60-day** horizon; it must fall inside the
  doctor's working hours for that date **in the doctor's tz** (§13.2–3).
- `ends_at = starts_at + type.duration_minutes`.

## 4. Caching availability
Computed windows are cached in Redis with a **short TTL** and **invalidated on any booking or
schedule change** for that doctor. On a Redis miss or failure the service recomputes from Postgres —
caching is an optimization, never a correctness dependency. Booking never reads a slot from cache to
decide validity; the DB constraint is the authority.

## 5. Performance budget (CLAUDE.md §17)
- **Doctor search < 400ms**, **two-week slot computation < 300ms**.
- No N+1 across doctors — batch schedule/booking reads with `whereIn`.
- Every read index-backed (`idx_consultations_doctor_id_starts_at`,
  `idx_working_hours_doctor_id_weekday`, `idx_schedule_exceptions_doctor_id_date`); no `SELECT *`.
