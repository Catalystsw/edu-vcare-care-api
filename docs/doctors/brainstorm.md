---
title: "Doctors module — Brainstorm (pointer)"
owner: care-team
service: care-service
module: doctors
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [module, doctors, brainstorm, onboarding]
related: [spec, ../prd/phase-1, ../architecture/data-model, ../adr/0006-file-storage-presigned-urls]
---

# Doctors — Brainstorm (pointer)

Intent, scope and open questions for the `doctors` module are carried by the locked Phase-1 PRD
([`../prd/phase-1.md`](../prd/phase-1.md)) and the data-model/security shards, not a free-standing
brief. This file exists only as the workflow anchor.

- **This slice (US1):** doctor onboarding + self-service — a user applies, edits their own profile,
  toggles `isAcceptingPatients`, uploads verification documents (presigned, ADR 0006) and reads their
  own application. See [`spec.md`](./spec.md).
- **Deferred (US3):** discovery — `GET /doctors`, `GET /doctors/{id}`, `GET /doctors/{id}/slots`
  (eligibility-filtered search, Identity name hydration via Case 2, slot computation). It **extends
  this same module**; the onboarding schema and DTOs below are designed to carry it.
- **Deferred (US2):** admin verification/suspension drives `verification_status` transitions — **not**
  self-serve here.

Open questions live at the foot of [`spec.md`](./spec.md).
