---
title: "Doctors module — Tasks"
owner: care-team
service: care-service
module: doctors
status: in-progress
last_verified: 2026-07-28
tags: [module, doctors, tasks]
related:
  - spec
  - ../../contracts/openapi.yaml
  - ../adr/0006-file-storage-presigned-urls
---

# doctors — Tasks

_Source: docs/doctors/spec.md • Updated: 2026-07-28_

## Legend
- [ ] todo · [~] in-progress · [x] done

## Tasks (onboarding & self-service half · US1)
- [x] (migration) doctor_profiles — partial-unique user_id, uq public_id, verification_status idx, languages GIN, CHECKs, soft-delete
- [x] (migration) verification_documents — fk_verification_documents_doctor_id + idx, type/status CHECKs, uq public_id, soft-delete
- [x] (lib/storage) StoragePresigner interface + LocalStoragePresigner (ADR 0006) + types.ts
- [x] (entity) DoctorProfile, VerificationDocument
- [x] (enums) VerificationStatus, DocumentType, DocumentStatus
- [x] (request-dto) DoctorApplyDto, DoctorUpdateDto, UploadUrlRequestDto, VerificationDocumentCreateDto
- [x] (response-dto) DoctorResponseDto, VerificationDocumentResponseDto, DoctorApplicationResponseDto, UploadUrlResponseDto
- [x] (repository) doctor-profile.repository (insert/findByUserId/findByPublicId/findById/update/updateVerificationStatus/list)
- [x] (repository) verification-document.repository (insert/findByDoctorId)
- [x] (errors) DoctorProfileExists, DoctorProfileNotFound, InvalidFileType, InvalidStorageKey, InvalidTimezone, InvalidCursor
- [x] (service) DoctorsService — apply/getMyProfile/updateMyProfile/createUploadUrl/recordDocument/getMyApplication + consumer surface (getProfileByUserId/getByPublicId/setVerificationStatus/listApplications)
- [x] (controller) DoctorsController — 6 endpoints, DTOs only, server-side ownership
- [x] (tokens) STORAGE_PRESIGNER, DOCTORS_SERVICE, DOCTORS_CONTROLLER (app/doctors/tokens.ts)
- [x] (register) registerDoctors(container) (app/doctors/register.ts)
- [x] (routes) doctorsRoutes — authenticate + non-strict idempotency on writes
- [x] (tests) unit — service (rules 1-9), repository, presigner (39 cases, all green via `npx jest tests/unit/doctors`)
- [x] (tests) integration — apply→me→upload-url→documents→application + 404/409/400 (tests/integration/doctors.integration.test.ts)

## Deferred / handed off (NOT this agent, per deferred-wiring rules)
- [ ] (wire) central reconciler: call `registerDoctors(container)` in lib/di/container.ts, mount `doctorsRoutes` at `/doctors` in src/routes.ts
- [ ] (env) add zod-validated STORAGE_UPLOAD_URL_TTL_SECONDS / STORAGE_DOWNLOAD_URL_TTL_SECONDS / STORAGE_ENDPOINT (+ storage secrets) to lib/config/env.ts — presigner currently uses env.s3 + pkg/time TTL constants
- [ ] (rate-limit) apply platform rate limiter to POST /doctors/apply and /me/documents/upload-url once the shared limiter middleware lands in lib/
- [ ] (audit) record credential-file access (upload/record) via the audit writer once an AuditAction vocabulary value for document access exists (audit enums.ts is owned elsewhere; append-only, not editable here)
- [ ] (specialties) link dto.specialtyIds inside the apply transaction once the specialties/doctor_specialties seam lands (spec §8 #2)
- [ ] (US2) admin verification transitions consume DoctorsService.setVerificationStatus/listApplications
- [ ] (US3) discovery extends this module (search, slots, name hydration)
