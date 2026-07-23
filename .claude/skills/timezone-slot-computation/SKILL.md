---
name: timezone-slot-computation
description: Use when implementing or reviewing availability/slot computation, booking, reschedule, or any doctor-schedule feature in the Care service. Covers the never-store-slots rule, the compute algorithm, doctor-tz vs patient-tz rendering, UTC storage, booking horizon/past rules, the DB overlap constraint, idempotent booking, and the hot-path performance budget.
---

# Timezone & slot computation

Scheduling is the hot path and the subtlest correctness area in Care. Two rules dominate everything else: **slots are never stored**, and **every timestamp is UTC with timezone handled explicitly**.

## Golden rule — slots are never stored
There is no `slots` table. Availability is **computed per request**:

```
available(doctor, date-range, consultationType) =
    WorkingHours(doctor)                    # recurring weekly, in the DOCTOR's tz, incl. split shifts
  − ScheduleExceptions(doctor, range)        # day_off  and  custom_hours overrides
  − booked Consultations(doctor, range)      # only active states block time
  ⟶ sliced into slots of consultationType.duration_minutes
  ⟶ computed in the DOCTOR's timezone
  ⟶ rendered in the PATIENT's timezone for display
```

Storing materialized slots creates a second source of truth that drifts the moment hours or bookings change. Compute; don't store.

## Timezone discipline
- **All timestamps are `TIMESTAMPTZ`, stored UTC.** WorkingHours use `start_time`/`end_time` + `weekday` interpreted in the doctor's tz; consultations store absolute `starts_at`/`ends_at` in UTC.
- Every user has a `timezone`. The doctor sets availability in **their** tz; the patient sees slots in **theirs**.
- **Never do raw offset math** (`Date.now() + n*3600*1000`, `+ tzOffset`). Use the tz-aware helpers in `pkg/utils/time.ts` (backed by the platform's timezone library). Must be **DST-safe** — an offset is not constant across the year.

## Booking rules (PRD §8)
- **No booking in the past; max horizon 60 days.**
- **Duration comes from the ConsultationType**, never a global constant.
- Bookings must fall inside the doctor's working hours for that date, evaluated in the **doctor's** tz.
- **A doctor can never have two overlapping consultations** — enforced by a DB **exclusion constraint** (`btree_gist`, `tstzrange … WITH &&`, filtered to active states). See the `write-migration` skill. The service may pre-check for a friendly message, but the constraint is the source of truth.
- **Booking is transactional and idempotent** on a client-supplied `Idempotency-Key`: a duplicate submission must not double-book, and two concurrent attempts on one slot must not both succeed — one wins, the other gets `409 SlotTaken` (the exclusion-constraint violation, mapped to an `AppError`).

## Reschedule / leave
- **Reschedule** moves the consultation atomically and releases the old slot in the same transaction.
- **Blocking time that already holds bookings** must warn and **list the affected consultations before confirming**; on confirm, those are flagged for admin follow-up and the patients notified.

## Performance (hot path)
- Budgets: **search < 400ms**, **two-week slot computation < 300ms**.
- **Cache availability windows** (short TTL); invalidate on booking / schedule / exception change.
- Index `consultations (doctor_id, starts_at)` and the working-hours/exception lookups.
- **No N+1 across doctors** — computing availability for a search page batches the schedule/booking reads with `whereIn`, never one query per doctor.

## Anti-patterns
- ❌ A `slots` table / materialized availability. ❌ Computing in server tz instead of doctor tz. ❌ Raw offset arithmetic or non-DST-safe math. ❌ A global slot-duration constant. ❌ App-only overlap check (race under concurrency) instead of the DB exclusion constraint. ❌ Per-doctor queries when rendering a search page.
