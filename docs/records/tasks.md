---
title: "Records module — Tasks"
owner: care-team
service: care-service
module: records
status: in-progress
last_verified: 2026-07-29
tags: [module, records, tasks, us5]
related:
  - spec
  - ../../contracts/openapi.yaml
---

# records — Tasks

_Source: docs/records/spec.md • Contract: contracts/openapi.yaml • Updated: 2026-07-29_

## Legend
- [ ] todo  ·  [~] in-progress  ·  [x] done

## Tasks (CLAUDE.md §17 build order)
- [x] (migration) `medical_records` table + indexes + FKs + partial-unique + comments
- [x] (migration) `medical_record_amendments` (append-only) + composite index
- [x] (migration) `record_attachments` + indexes + soft-delete
- [x] (entity) MedicalRecord / MedicalRecordAmendment / RecordAttachment
- [x] (request-dto) MedicalRecordCreateDto / MedicalRecordUpdateDto / UploadUrlRequestDto / RecordAttachmentCreateDto
- [x] (response-dto) MedicalRecordDto / MedicalRecordAmendmentDto / RecordAttachmentDto / UploadUrlResponseDto
- [x] (repository) medical-record / amendment / attachment repos (scoped finders, `*_COLUMNS`, no SELECT *)
- [x] (service) RecordsService — completed-consultation + assigned-doctor gates, 24h edit-vs-amend, blocking audit, presigning
- [x] (adapter) RecordsPortAdapter implements patients' RecordsPort
- [x] (controller) RecordsController
- [x] (routes) recordsRoutes (`/records`) + consultationRecordRoutes (`POST /consultations/:id/record`)
- [x] (wiring) tokens.ts + registerRecords(container) (rebinds RECORDS_PORT); deferred to reconciler (WIRING MANIFEST)
- [x] (tests) unit — RecordsService + RecordsPortAdapter
- [ ] (tests) integration — records.integration.test.ts  ← handed to /write-tests
- [ ] (manual-qa) CURL smoke  ← handed to /manual-qa
