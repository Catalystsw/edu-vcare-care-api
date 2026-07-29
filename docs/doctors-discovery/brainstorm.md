---
title: "Doctors — Discovery half — Brainstorm (pointer)"
owner: care-team
service: care-service
module: doctors
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [module, doctors, discovery, search, slots, brainstorm, us3]
related:
  - spec
  - ../doctors/spec
  - ../prd/phase-1
  - ../architecture/discovery-search
  - ../architecture/scheduling-and-slots
  - ../adr/0001-slots-computed-not-stored
---

# Doctors — Discovery half — Brainstorm (pointer)

Intent, scope and open questions for the **discovery half** of the `doctors` module are carried by the
locked Phase-1 PRD ([`../prd/phase-1.md`](../prd/phase-1.md), US3 + decisions #2/#5/#6, Case 2) and the
`discovery-search` / `scheduling-and-slots` architecture shards, not a free-standing brief. This file is
the workflow anchor; the design lives in [`spec.md`](./spec.md).

- **This slice (US3):** public discovery — `GET /doctors` (eligibility-filtered, rate-limited,
  cursor-paginated search with specialty/language/price filters and a `sortBy` allow-list),
  `GET /doctors/{id}` (public detail), `GET /doctors/{id}/slots` (computed availability, never stored).
  It **extends the same `doctors` module** built in US1; no new owned table — it reads the US1
  `doctor_profiles`/`doctor_specialties` and the US3 `schedules` inputs (`working_hours`,
  `schedule_exceptions`, `consultation_types`) plus `consultations`.
- **Depends on:** `schedules` module (US3, sibling — provides `working_hours`/`schedule_exceptions`/
  `consultation_types`), `consultations` reads (US4 table; discovery only *reads* active bookings to
  subtract them), `lib/identity-client` (`hydrateUsers`, Case 2 — degrade, never fail).
- **Not here:** onboarding/self-service (US1, [`../doctors/spec.md`](../doctors/spec.md)); admin
  verification/suspension that *drives* `verification_status` (US2); booking itself (US4).

Open questions live at the foot of [`spec.md`](./spec.md).
</content>
