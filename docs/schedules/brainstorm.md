---
title: "Schedules module — Brainstorm (self-service schedule config · US3)"
owner: care-team
service: care-service
module: schedules
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [module, schedules, working-hours, exceptions, consultation-types, brainstorm]
related:
  - spec
  - ../prd/phase-1
  - ../architecture/scheduling-and-slots
  - ../architecture/data-model
  - ../doctors/spec
  - ../../contracts/openapi.yaml
---

# Schedules — Brainstorm (US3 self-service half)

## Intent
Give a doctor self-service control over the **inputs** to availability, all under `/doctors/me/*`:
a recurring weekly template (`working_hours`), date-specific overrides (`schedule_exceptions`), and the
named offerings whose duration slices slots and whose price is charged (`consultation_types`). These three
tables are the left-hand side of the availability equation `WorkingHours − ScheduleExceptions − booked
Consultations` — the module **never computes or stores slots** (that is the discovery/booking half of US3;
see `../architecture/scheduling-and-slots.md`).

## Scope (this module)
- `GET/PUT /doctors/me/working-hours` — read + **full weekly replace** (transactional).
- `GET/POST/DELETE /doctors/me/exceptions(/{id})` — list (cursor-paginated) + add + remove.
- `GET/POST/PATCH /doctors/me/consultation-types(/{id})` — list + add + partial update.

## Out of scope
- Slot computation, `GET /doctors/{id}/slots`, discovery search, Case-2 name hydration — the other US3 half.
- Booking / consultations lifecycle (US4). Admin verification (US2). Anything clinical.

## Key decisions / principles
- **Ownership = caller owns the `doctor_profile`**, resolved server-side from the JWT (`user_id`); no
  `doctor` role claim required, no `X-User-Id` trusted (PRD #1, mirrors `../doctors/spec.md`). No profile ⇒ `404`.
- **DB invariants over app checks** where a constraint exists: `weekday BETWEEN 0 AND 6`,
  `end_time > start_time`, `chk_schedule_exceptions_shape`, `duration_minutes > 0`, `price >= 0`.
- **Wall-clock inputs** — `working_hours`/`schedule_exceptions` store `TIME`/`DATE` interpreted in the
  doctor's `timezone`; no instants here.
- **Currency lives on the profile**, not on `consultation_types` (data-model + contract) — price is minor units.
- **External addressing by `public_id` (UUID)** for the resources the contract addresses by `{id}`.

## Open questions (carried into the spec)
1. `working_hours` / `schedule_exceptions` have no `public_id` in `data-model.md`, but the contract exposes
   `id: uuid` for both and `DELETE /exceptions/{id}` needs external addressing — reconcile.
2. Contract's working-hours and consultation-types lists are **unpaginated** arrays (no `meta`), unlike
   CLAUDE.md §9 "all lists paginated"; only `exceptions` is cursor-paginated. Contract wins.
3. `consultation_types` soft-delete (task) vs `data-model.md` (no `deleted_at`) + no `DELETE` endpoint.
4. No `Idempotency-Key` parameter on any schedule write in the contract, vs CLAUDE.md §10.
