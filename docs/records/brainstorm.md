---
title: "Records module — Brainstorm"
owner: care-team
service: care-service
module: records
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [module, records, clinical, amendments, attachments, audit, us5, brainstorm]
related:
  - spec
  - ../prd/phase-1
  - ../architecture/medical-records
  - ../adr/0004-medical-record-amendments-table
  - ../adr/0006-file-storage-presigned-urls
  - ../audit/spec
  - ../doctors/spec
---

# Records — Brainstorm (US5)

## Intent
The clinical core of Care: one **medical record per completed consultation**, its **append-only
amendment history**, and its **signed-URL attachments**. This is the most tightly guarded data in the
service — every access is RBAC-gated, cross-owner reads return `404`, admins never touch clinical
notes, and **every access is audited (a failed audit fails the access)**.

## Scope
- `medical_records` (one per completed consultation), `medical_record_amendments` (append-only),
  `record_attachments` (signed-URL, soft-delete).
- Endpoints: create record on a consultation, read/edit/amend a record, list amendments, attachment
  upload-url + record-by-key + delete, and list a patient's records.

## Key intent decisions (trace to inputs)
- **24h edit-vs-amend** — `PATCH /records/{id}` edits in place within 24h of creation; at ≥24h the
  clinical fields freeze and the same call appends a `medical_record_amendments` row (reason required).
  Never a silent overwrite (CLAUDE.md §13.15, ADR 0004).
- **Amendments list is an ARRAY** (newest first, bounded per record) — PRD decision #7. The contract
  gained `MedicalRecordAmendmentListResponse` + `MedicalRecordAmendment` with this build.
- **Clinical DTO only on owner/assigned-doctor paths** — admins get `404` on any clinical route; the
  clinical response shape is never produced on an admin-reachable path (medical-records.md §5).
- **Audit is synchronous and blocking** — `AuditService.record(...)` is awaited before returning on
  reads and composed into the write transaction on writes; a rejection fails the access.
- **Files via presigned URLs (ADR 0006)** — attachments stored by key, served as short-lived signed
  GET URLs; reuses `lib/storage` from the doctors module.

## Cross-module dependencies
- **consultations** (must be `completed`, provides `patient_id`/`doctor_id`/assignment) — read via the
  consultations **service**, never its repository.
- **patients** (`patient_profiles` → the record's patient; `GET /patients/{id}/records`).
- **audit** (`AuditService.record`) — the blocking writer.
- **`lib/storage`** presigner (from doctors/US1) for attachment upload/download URLs.
- **doctors** (`doctor_profiles`) — the assigned doctor and the doctor↔consulted-patient check.

## Open questions (carried to spec §8)
1. Numeric vs UUID Identity `user_id` (same platform-wide mismatch flagged in doctors §8).
2. Amendments list: array-not-paginated (decision #7) vs CLAUDE.md §9 "all lists paginated" — the
   contract wins (array); confirm.
3. `GET /patients/{id}/records` `sortBy` allow-list vs contract params (decision #6).
