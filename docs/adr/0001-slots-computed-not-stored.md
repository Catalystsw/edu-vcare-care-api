---
title: "ADR 0001: Compute availability slots per request, never store them"
owner: care-team
service: care-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, scheduling, slots]
related: [scheduling-and-slots, data-model]
---

# ADR 0001 — Compute availability slots per request, never store them

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** care-team

## Context
Patients browse doctor availability and book into it. We can model availability two ways: (a)
**materialize** a `slots` table (pre-generate every bookable window per doctor) and mark rows taken,
or (b) **derive** availability on read from the schedule inputs a doctor already maintains
(`working_hours`, `schedule_exceptions`, `consultation_types`) minus their active bookings.

## Decision
**Derive availability per request.** There is **no `slots` table.** Availability is computed as
`WorkingHours − ScheduleExceptions − booked Consultations`, sliced by the **ConsultationType**
duration, in the doctor's timezone and rendered in the patient's. Only the *inputs* are stored;
availability is a function of them. Algorithm:
[scheduling-and-slots.md](../architecture/scheduling-and-slots.md).

## Consequences
- ➕ **No stale slots.** A working-hours edit, a new day-off, or a booking changes the answer
  instantly — there is no derived table to fan out to and no missed write to show a wrong time.
- ➕ **Duration is per consultation type**, not baked into pre-generated rows, so changing a type's
  duration needs no backfill.
- ➕ Storage stays small; the schedule is a handful of rows per doctor, not thousands of slot rows.
- ➖ **Computation is on the hot path.** We hold a hard budget (two-week computation < 300ms) and
  meet it with indexed range reads, no N+1 across doctors, and a short-TTL Redis cache of computed
  windows (invalidated on booking/schedule change).
- ⚠️ Non-overlap can no longer lean on a unique slot row — it becomes a DB invariant on
  `consultations`. See [ADR 0002](./0002-overlap-exclusion-constraint.md).

## Alternatives considered
- **Materialized `slots` table** — simple reads, but stale-data risk on every schedule/booking
  change, heavy fan-out writes, painful duration/timezone changes, and backfill on every edit.
  Rejected.
