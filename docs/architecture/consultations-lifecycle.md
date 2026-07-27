---
title: Care Service — Consultations Lifecycle
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, consultations, state-machine, lifecycle, explanation]
related: [scheduling-and-slots, medical-records, security-and-privacy]
---

# Consultations Lifecycle

The consultation state machine and the guards on every transition. Rules trace to CLAUDE.md
§13.9–§13.12.

## 1. States
```
                 ┌──────────── cancel ───────────┐
                 ▼                                │
  booked ──▶ waiting ──▶ in_progress ──▶ completed
    │           │             │
    │           │             └── (record may be written; see medical-records.md)
    │           │
    └── cancel ─┴── cancel / no_show ──▶  cancelled | no_show   (terminal, immutable)
```
- **Active** (blocks the doctor's time via the exclusion constraint): `booked`, `waiting`,
  `in_progress`.
- **Terminal** (immutable — §13.9): `completed`, `cancelled`, `no_show`. No transition leaves a
  terminal state; a terminal consultation is never re-opened.

## 2. Transitions and their guards
| Transition | Endpoint | Who | Guard |
|---|---|---|---|
| create → `booked` | `POST /consultations` | patient (verified email) | booking guards — see [scheduling-and-slots.md](./scheduling-and-slots.md) |
| `booked` → `waiting` | `PATCH /consultations/:id/join` (patient) | participant | only within the session window; sets `joined_at` |
| `waiting` → `in_progress` | `PATCH /consultations/:id/start` | assigned doctor | doctor present; within session window |
| `in_progress` → `completed` | `PATCH /consultations/:id/complete` | assigned doctor | unlocks record creation (§13.13) |
| any active → `cancelled` | `PATCH /consultations/:id/cancel` | participant / admin | policy window (below); records `cancel_reason`, `cancelled_by` |
| active → `no_show` | `PATCH /consultations/:id/no-show` | assigned doctor / admin | only **after** `starts_at` + grace (§13.11) |
| reschedule (stays `booked`/`waiting`) | `PATCH /consultations/:id/reschedule` | participant | policy window; re-runs booking guards + overlap check for the new time |

## 3. The policy window (cancel / reschedule)
- **Patients** may cancel or reschedule only **outside the policy window** — default **2 hours**
  before `starts_at` (§13.10). Inside the window the patient gets a `422`/`409`-class error; the
  slot stays held.
- **Admins are unrestricted** — they can cancel/reschedule at any time (used for the suspended-doctor
  cleanup flow — see [integration-and-resilience.md](./integration-and-resilience.md)).
- Reschedule is a guarded re-book: it re-validates future/horizon/working-hours and re-checks
  overlap via the exclusion constraint for the new window; it is **transactional and idempotent**
  (`strict` key) exactly like booking.

## 4. `no_show` grace
`no_show` is only valid **after** `starts_at` plus a grace period. Before start+grace the
consultation is still `booked`/`waiting` and marking no-show is rejected — this prevents a doctor
closing out a patient who is merely early or still within the grace.

## 5. Waiting room & the meeting link
- `GET /consultations/waiting-room` lists the doctor's currently `waiting` patients.
- **Care integrates no video provider.** The assigned doctor sets a **`meeting_url`** (their own
  conferencing link) via `PATCH /consultations/:id/meeting-link` when confirming the appointment. The
  link is **surfaced only within the session window** (§13.12): `join` sets `joined_at` and returns the
  `meeting_url` to a participant; outside the window Care does not hand it out. Care stores and gates the
  link but never validates or hosts the meeting. See [ADR 0009](../adr/0009-doctor-supplied-meeting-link.md).

## 6. Idempotency & transactions
All state-changing consultation endpoints are Redis-idempotent; booking, reschedule, and cancel use
`strict:true`. Each transition is a service-owned transaction (all-or-nothing) that also invalidates
the affected doctor's cached availability window.

## 7. Suspended-doctor interaction
Suspending a doctor does **not** silently drop their future consultations — those are **flagged for
admin follow-up** (§13.7) and handled via the admin-unrestricted cancel/reschedule path. See
[integration-and-resilience.md](./integration-and-resilience.md) Case 3.
