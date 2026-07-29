---
title: Specialties — Tasks
owner: care-team
service: care-service
module: specialties
status: in-progress
last_verified: 2026-07-29
tags: [module, specialties, tasks]
related: [spec, data-model, doctors]
---

# specialties — Tasks

_Source: docs/specialties/spec.md • Updated: 2026-07-28_

## Legend
- [ ] todo  ·  [~] in-progress  ·  [x] done

## Tasks (mandatory build order — CLAUDE.md §17)
- [x] (migration) `specialties` table + uq_slug / uq_public_id / idx_created_at / idx_name + comments
- [x] (migration) `doctor_specialties` join + FKs + uq(doctor_id,specialty_id) + partial-unique one-primary + idx_specialty_id / idx_doctor_id
- [x] (entity) Specialty
- [x] (request-dto) SpecialtyCreateDto, SpecialtyUpdateDto, SpecialtyQueryDto
- [x] (response-dto) SpecialtyResponseDto
- [x] (repository) SPECIALTY_COLUMNS + toEntity; insertSpecialty / findByPublicId / findBySlug / updateByPublicId / listSpecialties; join helpers findSpecialtiesByDoctorId / deleteDoctorSpecialties / insertDoctorSpecialties
- [x] (service) SpecialtiesService (list/create/update + resolveBySlug/listByDoctorId/setDoctorSpecialties); maps 23505 → SpecialtySlugTaken; setDoctorSpecialties is a transactional replace (composes a passed conn)
- [x] (controller) SpecialtiesController
- [x] (errors) SpecialtyNotFoundError, SpecialtySlugTakenError
- [x] (types) SpecialtyRow, SpecialtyListQuery, SPECIALTY_SORTABLE allow-list
- [x] (tokens) SPECIALTIES_TOKENS
- [x] (register) registerSpecialties(container)
- [x] (routes) specialtiesRoutes — GET (public) · POST (admin+idempotency) · PATCH (admin+idempotency)
- [ ] (mount) mount at `/specialties` in src/routes.ts  ← DEFERRED (parent wiring owns src/routes.ts)
- [x] (unit-tests) service rules 1-8 + routes admin-guard
- [x] (integration-tests) public list, create→dup-slug 409, patch, non-admin 403, unlisted sortBy 400
- [ ] (manual-qa) CURL smoke  ← handed to /manual-qa

## Notes
- Repo mid-parallel-build: DI wiring is deferred via `registerSpecialties(container)` + module-local
  `SPECIALTIES_TOKENS`; `src/lib/di/{container,tokens}.ts` and `src/routes.ts` are NOT edited here.
  WIRING MANIFEST is returned to the parent for mount.
- Verification: `npx jest tests/unit/specialties` (integration needs live DB/Redis; run by parent).
</content>
</invoke>
