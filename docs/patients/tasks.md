---
title: "Patients module — Tasks (US4)"
owner: care-team
service: care-service
module: patients
status: in-progress
last_verified: 2026-07-28
tags: [module, patients, tasks, us4]
related:
  - spec
  - ../../contracts/openapi.yaml
---

# patients — Tasks

_Source: docs/patients/spec.md • Updated: 2026-07-28_

## Legend
- [ ] todo · [~] in-progress · [x] done

## Build order (CLAUDE.md §17)
- [x] (migration) `patient_profiles` — partial unique `uq_patient_profiles_user_id WHERE deleted_at IS NULL`, `uq_patient_profiles_public_id`, soft-delete, `timezone` no-default (`20260728001010_create_patient_profiles.ts`)
- [x] (entity) `PatientProfile`
- [x] (enums) `PROFILE_ACCESS_STATUSES`, `RECORD_ACCESS_STATUSES`
- [x] (errors) `PatientProfileNotFound` / `TimezoneRequired` / `InvalidTimezone` / `InvalidDateOfBirth` / `RecordsListingNotImplemented`
- [x] (types + ports) `ConsultationRelationshipPort`, `RecordsPort`, service/repo shapes
- [x] (tokens) `PATIENT_TOKENS` incl. `CONSULTATION_RELATIONSHIP_PORT`, `RECORDS_PORT` (module-local `tokens.ts`)
- [x] (request-dto) `PatientUpdateDto`
- [x] (response-dto) `PatientResponseDto`
- [x] (repository) `findByUserId` / `findByPublicId` / `insertProfile` / `updateByUserId` (explicit `PATIENT_PROFILE_COLUMNS`, no `SELECT *`)
- [x] (service) `PatientService` — lazy upsert, race resolution, self-or-consulted-doctor access
- [x] (controller) `PatientController` — getMe / updateMe / getById / getRecords
- [x] (routes) `patientsRoutes` (`routes.ts`)
- [x] (register) `registerPatients(container)` (`register.ts`) — binds service + controller only
- [x] (tests) unit — `tests/unit/patients/patient.service.test.ts` (24 tests, all business rules)
- [~] (tests) integration — `tests/integration/patients.integration.test.ts` (SKIPPED until reconciler mounts `/patients` + US4 binds the port)

## Deferred wiring (reconciler / US4 / US5)
- [ ] reconciler: call `registerPatients(container)` at boot + mount `patientsRoutes` at `/patients` in `src/routes.ts`
- [ ] US4 (consultations): bind `CONSULTATION_RELATIONSHIP_PORT` → its relationship-probe impl; add `idx_consultations_doctor_id_patient_id`
- [ ] US5 (records): bind `RECORDS_PORT` → record-listing impl (until then `GET /patients/{id}/records` returns 501)
- [ ] un-skip the integration suite once the mount + port bindings land

## Notes / decisions
- `ConsultationRelationshipPort.hasRelationship(doctorId, patientId, statuses)` — `doctorId` is passed the **caller's Identity user_id** (not `doctor_profiles.id`) so `patients` needs no dependency on the `doctors` module; the US4 impl resolves `doctor_profiles.id` internally.
- The JWT tz fallback (spec §4 rule 2) is decoded from the already-verified cookie in the controller (`authenticate` does not surface a tz claim on `req.user`, and lib is out of edit scope for this build).
