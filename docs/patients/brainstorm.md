---
title: "Patients module — Brainstorm (US4)"
owner: care-team
service: care-service
module: patients
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [module, patients, brainstorm, us4]
related:
  - spec
  - ../prd/phase-1
  - ../architecture/data-model
  - ../architecture/medical-records
  - ../../contracts/openapi.yaml
---

# Patients — Brainstorm (US4)

## Intent
The `patients` module owns the **patient-side profile** (`patient_profiles`) and the **access surface**
for reading a patient profile and (delegated) a patient's medical records. It is the demand side of the
marketplace: every authenticated non-doctor user is a patient by default (PRD #1). The profile carries
the `timezone` used to render slots and the light medical context (allergies, chronic conditions) a
doctor sees before a visit.

## Scope (US4)
- `patient_profiles` migration (Identity `user_id` reference, **not** an FK; soft-delete; partial-unique
  one-active-profile-per-user).
- `GET /patients/me`, `PATCH /patients/me` — self read + **lazy upsert** on first PATCH (PRD #3).
- `GET /patients/{id}` — self, or a doctor who has **consulted** this patient (verified by a
  consultations query); cross-owner → **404, not 403** (CLAUDE.md §15).
- `GET /patients/{id}/records` — patient-side **access rule** specified here; the record listing + DTO
  are delivered by the `records` module in **US5**.

## Key decisions / open threads
- **Lazy upsert** — no row exists until the first `PATCH /patients/me` (or first booking, handled by the
  `consultations` module). `timezone` is required at creation time; seed from a JWT tz claim when present.
- **The consulted-patient relationship is a shared query** across `patients` (profile access, US4) and
  `records` (record access, US5). It reads the `consultations` table (owned by the `consultations`
  module, also US4). Modelled as a narrow **port** so `patients` does not import `consultations`
  internals and can be unit-tested with a stub. See spec §4/§7 for the seam.
- **Status set for "consulted"** — profile access uses the care-relationship set
  (`booked|waiting|in_progress|completed`, i.e. excludes `cancelled`/`no_show`) so a doctor can view a
  patient's profile ahead of an upcoming visit; record access (US5) is stricter (`completed` only, since
  a record exists only for a completed consultation). Flagged for confirmation in spec §9.
- **Patients never write clinical fields** — editable data is profile-only (allergies, chronic
  conditions); clinical fields live on `medical_records`, written only by the assigned doctor (US5).

## Non-goals
Consultation booking/lifecycle (`consultations` module, US4) · medical-record CRUD/amendments/attachments
(`records`, US5) · Identity account state · anything in CLAUDE.md §19.
