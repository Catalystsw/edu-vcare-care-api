---
title: "Consultations module — Tasks"
owner: care-team
service: care-service
module: consultations
status: in-progress
last_verified: 2026-07-29
tags: [module, consultations, tasks, booking, lifecycle]
related:
  - spec
  - ../../contracts/openapi.yaml
---

# consultations — Tasks

_Source: docs/consultations/spec.md • Updated: 2026-07-29_

## Legend
- [ ] todo · [~] in-progress · [x] done

## Tasks (CLAUDE.md §17 build order)
- [x] (migration) `20260728003000_create_consultations.ts` — table + snapshots + status CHECK,
  FKs (doctor/patient/type) + covering indexes, `uq_public_id`, `(doctor_id, starts_at)`,
  `(doctor_id, patient_id)` relationship probe, `(type_id)`, and the `btree_gist`
  `excl_consultations_no_overlap` EXCLUDE constraint (active states only, ADR 0002).
- [x] (enums) `ConsultationStatus`, `ACTIVE_STATUSES`/`TERMINAL_STATUSES` (lockstep with the
  constraint predicate), `ListRole`.
- [x] (errors) all §5 `AppError` instances (SlotUnavailable, DoctorNotEligible, EmailNotVerified,
  RuleViolation, PatientTimezoneRequired, InvalidTransition, OutsidePolicyWindow,
  OutsideSessionWindow, NoShowTooEarly, ConsultationNotFound, ConsultationTypeNotFound, Forbidden).
- [x] (entity) `Consultation` (+ joined public ids / counterparty user ids).
- [x] (request-dto) Create / Reschedule / Cancel / MeetingLink / NoShow / List-query / Calendar-query.
- [x] (response-dto) `ConsultationDto.from(entity, revealMeetingUrl)` — meeting_url gated.
- [x] (repository) insert / findByPublicId / lockByPublicId (FOR UPDATE) / updateConsultation /
  existsRelationship / findActiveForDoctor / listForParticipant / listWaitingRoom / listCalendar —
  explicit `<MODULE>_COLUMNS`, joins for public ids, keyset cursor; never `SELECT *`.
- [x] (schedule-guard) `schedule-window.ts` — pure DST-safe doctor-tz working-hours computation.
- [x] (service) `ConsultationsService` — booking (snapshot + 23P01→409), lifecycle state machine,
  policy/session windows, no_show grace, reschedule, reads, cross-module seams; owns transactions.
- [x] (adapter) `ConsultationRelationshipAdapter` implements patients' `ConsultationRelationshipPort`.
- [x] (controller) `ConsultationsController` — validate → service → DTO → sendSuccess/sendPaginated.
- [x] (routes) `consultations.routes.ts` — authenticate + restrictTo + idempotency (strict on
  book/reschedule/cancel).
- [x] (di) `tokens.ts` + `registerConsultations(container)` — binds service/controller/adapter AND
  rebinds `CONSULTATION_RELATIONSHIP_PORT` off the placeholder.
- [~] (mount) mount `consultationsRoutes` at `/consultations` in `src/routes.ts` — DEFERRED to the
  central reconciler (this module may not edit `src/routes.ts`); see the WIRING MANIFEST.
- [x] (tests) unit — schedule-window, service (every §4 rule), adapter (49 tests passing).
- [ ] (tests) integration — `tests/integration/consultations.integration.test.ts` (real DB + the
  exclusion constraint) — handed to /write-tests.
- [ ] (manual-qa) CURL smoke — handed to /manual-qa.

## Deferred wiring (owned by the central reconciler)
1. In `src/lib/di/container.ts`, after `registerPatients(...)` (which binds the placeholder), call
   `registerConsultations(container)` — its port rebind (last-registration-wins) then replaces the
   deny-all `CONSULTATION_RELATIONSHIP_PORT` stub with the real query. Preconditions: doctors,
   schedules, patients, IdentityClient, Logger already registered.
2. In `src/routes.ts`, add `routes.use('/consultations', consultationsRoutes)`.
3. Promote the window knobs in `src/app/consultations/config.ts` (BOOKING_HORIZON_DAYS,
   SESSION_WINDOW_LEAD_MINUTES, NO_SHOW_GRACE_MINUTES, POLICY_WINDOW_HOURS) into the zod env schema
   (`lib/config/env.ts`) — currently module constants with the spec's safe defaults.

## Open questions (unchanged from spec §8 — need a human)
- List hydration surface (contract has no name field → no hydrated name emitted; cache warmed only).
- `PatientTimezoneRequired` as 422 vs 400. · `cancelledBy` int64 external shape. · `role` default
  `patient`. · reschedule "one reschedule per key" idempotency semantics.
