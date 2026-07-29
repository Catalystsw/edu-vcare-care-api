---
title: "Consultations module — Brainstorm"
owner: care-team
service: care-service
module: consultations
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [module, consultations, booking, lifecycle, brainstorm]
related:
  - spec
  - ../prd/phase-1
  - ../architecture/consultations-lifecycle
  - ../architecture/scheduling-and-slots
  - ../architecture/data-model
  - ../adr/0002-overlap-exclusion-constraint
  - ../adr/0005-consultation-price-snapshot
  - ../adr/0009-doctor-supplied-meeting-link
  - ../../contracts/openapi.yaml
---

# Consultations — Brainstorm (US4, the booking + lifecycle core)

## Intent
The heart of the marketplace: a verified-email patient books a real-time video consultation with an
eligible doctor, and both parties drive it through its lifecycle to a `completed` state that unlocks a
clinical record. This module owns the `consultations` table — **the row that carries the platform's
single hardest invariant: a doctor is never double-booked.**

## Why this is the most important module
- It is the only place the **`btree_gist` exclusion constraint** lives — non-overlap is a *DB* invariant,
  not an app check (ADR 0002). Every other safety property (idempotency, transactions, guards) layers on
  top of it.
- It snapshots the **money + duration + patient tz** at booking (ADR 0005) so a later type edit never
  rewrites financial history.
- It is a **state machine** (`booked → waiting → in_progress → completed`; `cancelled`/`no_show`
  terminal) with a different actor and guard on every edge.

## Scope
- Booking (`POST /consultations`): transactional + strict-idempotent; eligibility, working-hours-in-
  doctor-tz, no-past, 60-day horizon, duration/price/currency/tz snapshots, overlap → 409.
- Lifecycle PATCHes: `join`, `start`, `complete`, `no-show`, `reschedule`, `cancel`, `meeting-link`.
- Reads: `GET /consultations` (own, patient/doctor view), `/waiting-room` (doctor), `/calendar`
  (doctor date range), `GET /consultations/{id}` (participant only).

## Dependencies (all must exist first)
- **schedules** (US3) — `consultation_types` (duration + price source for the snapshot),
  `working_hours` + `schedule_exceptions` (booking-guard working-hours check in the doctor tz).
- **doctors** (US1/US3) — `doctor_profiles` (eligibility: `verified` + `is_accepting_patients`;
  `timezone`, `currency`).
- **patients** (US4 sibling) — `patient_profiles` (patient tz; lazily upserted; required at booking).
- **lib/identity-client** (US2) — Case 2 batch hydration of the counterparty name for list views.
- **lib** infra — `authenticate`, `idempotency({strict:true})`, `validateBody`, `sendSuccess`/
  `sendPaginated`, `knex` trx, `redis` (availability-cache invalidation), `pkg/utils/time` (tz-aware).

## Open questions carried into the spec
1. **List hydration surface.** The contract's `Consultation` schema exposes **no** counterparty-name
   field, yet the PRD/identity-client spec say US4 lists hydrate the other party's name via Case 2.
   Where does the hydrated name land? Contract wins → spec exposes no name until the contract adds one.
2. **Patient-timezone-missing at booking.** Which status code when the patient has no tz set and no JWT
   tz claim is available to seed it — `422` (booking precondition) vs `400` (bad request)?
3. **`cancelledBy` external shape.** Contract exposes it as `int64` (Identity user id) while every other
   external id is a UUID — confirm intentional.
