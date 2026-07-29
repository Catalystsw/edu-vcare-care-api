---
title: "Schedules module — Tasks"
owner: care-team
service: care-service
module: schedules
status: in-progress
last_verified: 2026-07-29
tags: [module, schedules, tasks]
related:
  - spec
  - ../../contracts/openapi.yaml
  - ../doctors/spec
---

# schedules — Tasks

_Source: docs/schedules/spec.md • Updated: 2026-07-29_

## Legend
- [ ] todo · [~] in-progress · [x] done

## Tasks
- [x] (migration) working_hours — weekday/time-order CHECKs, FK→doctor_profiles, (doctor_id,weekday) idx, public_id
- [x] (migration) schedule_exceptions — type CHECK + chk_schedule_exceptions_shape, FK, (doctor_id,date) idx, public_id
- [x] (migration) consultation_types — duration>0/price>=0 CHECKs, soft-delete, FK, partial (doctor_id) idx, public_id
- [x] (enums) ExceptionType (day_off | custom_hours)
- [x] (entity) WorkingHour, ScheduleException, ConsultationType
- [x] (request-dto) WorkingHoursReplaceDto (+WorkingHourItemDto), ScheduleExceptionCreateDto, ScheduleExceptionQueryDto, ConsultationTypeCreateDto, ConsultationTypeUpdateDto
- [x] (response-dto) WorkingHourDto, ScheduleExceptionDto, ConsultationTypeDto
- [x] (repository) working-hour (findByDoctorId/deleteByDoctorId/insertMany), schedule-exception (insert/list/deleteByPublicId), consultation-type (find/insert/update)
- [x] (errors) DoctorProfileNotFound, InvalidWorkingHours, InvalidScheduleException, ScheduleExceptionNotFound, ConsultationTypeNotFound, InvalidCursor
- [x] (service) ScheduleService — ownership via DoctorsService, transactional PUT replace, shape/overlap validation; registered via registerSchedules
- [x] (controller) SchedulesController — registered via registerSchedules
- [x] (routes) schedulesRoutes — GET/PUT working-hours, GET/POST/DELETE exceptions(/:id), GET/POST/PATCH consultation-types(/:id)
- [x] (tokens/register) SCHEDULES_SERVICE/SCHEDULES_CONTROLLER + registerSchedules(container)
- [ ] (mount) mount schedulesRoutes at /doctors/me in src/routes.ts + call registerSchedules ← DEFERRED to central reconciler (see WIRING MANIFEST)
- [x] (tests-unit) tests/unit/schedules/schedule.service.test.ts — 38 tests, all business rules (weekday range, time order, overlap, exception shape, duration>0, owner-only, PUT transactional)
- [x] (tests-integration) tests/integration/schedules.integration.test.ts — real HTTP; typechecked (run under jest.integration.config.js with live DB/Redis)
- [ ] (manual-qa) CURL smoke ← handed to /manual-qa

## Notes
- Deferred-wiring: this module does NOT edit src/lib/di/{container,tokens}.ts or src/routes.ts.
  The central reconciler must call `registerSchedules(container)` AFTER `registerDoctors(container)`
  (ScheduleService injects DoctorsService) and mount `schedulesRoutes` at `/doctors/me`.
- Open questions from spec §8 (public_id on working_hours/exceptions, unpaginated lists, soft-delete
  without DELETE endpoint, Idempotency-Key contract annotation) implemented as specced; flagged for
  human reconciliation of data-model.md / openapi.yaml.
