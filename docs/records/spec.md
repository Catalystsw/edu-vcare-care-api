---
title: "Records module — Spec (medical records, amendments, attachments)"
owner: care-team
service: care-service
module: records
status: approved
diataxis: reference
last_verified: 2026-07-29
tags: [module, records, clinical, amendments, attachments, audit, rbac, us5, spec]
related:
  - brainstorm
  - ../prd/phase-1
  - ../architecture/medical-records
  - ../architecture/data-model
  - ../architecture/security-and-privacy
  - ../adr/0004-medical-record-amendments-table
  - ../adr/0006-file-storage-presigned-urls
  - ../audit/spec
  - ../doctors/spec
  - ../../contracts/openapi.yaml
---

# Records — Spec (US5)

> **Contract is the source of truth.** This spec mirrors the `records` tag of
> [`contracts/openapi.yaml`](../../contracts/openapi.yaml) (`POST /consultations/{id}/record`,
> `GET/PATCH /records/{id}`, `GET /records/{id}/amendments`, the attachment endpoints, and
> `GET /patients/{id}/records`). On any divergence the contract wins and the gap is recorded under
> [Open questions](#8-open-questions). Platform-altitude context (data-ownership, the platform audit
> model) lives in the hub ([`../vcare-hub`](../../../vcare-hub)); this doc is Care-scoped and links up.

The clinical core of Care and its most tightly guarded data. Every rule traces to CLAUDE.md §13.13–19
and §15, to [medical-records.md](../architecture/medical-records.md), and to ADR 0004 (amendments) +
ADR 0006 (presigned files).

---

## 1. Overview

The `records` module owns the **medical record** produced by a completed consultation, its **immutable
amendment history**, and its **signed-URL attachments**.

**Owns (tables):** `medical_records`, `medical_record_amendments`, `record_attachments`.

**Key principles**
- **One record per completed consultation** — a record exists only for a `completed` consultation and
  there is at most one, enforced by the partial unique index `uq_medical_records_consultation_id
  WHERE deleted_at IS NULL` (CLAUDE.md §13.13; medical-records.md §1).
- **Only the assigned doctor writes** — the writer/amender must be the consultation's assigned doctor,
  resolved server-side from the consultation, never from a request field (§13.14; medical-records.md §2).
- **Edit < 24h, amend ≥ 24h** — within 24h of creation `PATCH` edits in place; at ≥ 24h the clinical
  fields freeze and the correction is an appended `medical_record_amendments` row (reason required),
  **never a silent overwrite** (§13.15; ADR 0004; medical-records.md §3).
- **Patients read, never write** — a patient reads their own records and never writes a clinical field
  (§13.16; medical-records.md §4).
- **Admins never see clinical notes** — the clinical response shape is produced only on the
  owner/assigned-doctor code paths; admins get `404` on every clinical route (§13.19, §15;
  medical-records.md §5).
- **Cross-owner access returns `404`, not `403`** — the service never confirms the existence of a
  record you may not see (§15; `rbac-ownership-guard`).
- **Every access is audited, and audit failure fails the access** — every read, create, amend, and
  attachment change writes an `audit_logs` row via `AuditService.record`, which is **awaited before
  returning** (reads) or **composed into the write transaction** (writes); a rejection propagates and
  the access fails (§13, §15; medical-records.md §6; audit/spec §4 rule 3).
- **Files by key, served as signed expiring URLs** — attachment `file_url` is a storage key; raw
  storage URLs never appear in a response or a log (§15; ADR 0006).
- **External addressing by `public_id` (UUID)**; numeric ids are internal only (PRD decision #8).

**Dependencies** (cross-module calls go through **services**, never another module's repository —
CLAUDE.md §3)
- **consultations** — the consultation must be `completed`; it supplies the record's `patient_id`,
  `doctor_id` (the assigned doctor), and the assignment used for ownership. Read via the consultations
  service.
- **patients** (`patient_profiles`) — the record's patient; backs `GET /patients/{id}/records`.
- **doctors** (`doctor_profiles`) — the assigned doctor and the **doctor↔consulted-patient** relationship.
- **audit** — `AuditService.record(entry, conn?)`, the single blocking seam (audit/spec §Appendix).
- **`lib/storage`** — the `StoragePresigner` introduced in US1 (doctors/spec §6, ADR 0006), reused for
  attachment upload/download URLs.
- **`lib/auth`** (`authenticate`), `lib/idempotency`, `lib/validation`, `lib/http`, `lib/knex`, `lib/di`.

---

## 2. Database schema

Raw-SQL knex migration (CLAUDE.md §7, `write-migration` skill), append-only, each index commenting the
query path it serves. `TIMESTAMPTZ` UTC throughout. Mirrors
[data-model.md](../architecture/data-model.md) → `medical_records` / `medical_record_amendments` /
`record_attachments`. Migration order: `medical_records` → `medical_record_amendments` →
`record_attachments` (FK dependency order); all reference `consultations`/`patient_profiles`/
`doctor_profiles` which ship earlier (US4/US1).

### 2.1 `medical_records`

One row per **completed** consultation; clinical fields freeze after 24h (amendments thereafter).

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external addressing (PRD #8) |
| `consultation_id` | `BIGINT NOT NULL` | FK → `consultations(id)`; the consultation must be `completed` (enforced in the service, not the DB) |
| `patient_id` | `BIGINT NOT NULL` | FK → `patient_profiles(id)` |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)`; the **assigned** doctor |
| `chief_complaint` | `TEXT NULL` | clinical |
| `examination_notes` | `TEXT NULL` | clinical — **never** in logs, **never** to admins |
| `diagnosis_text` | `TEXT NULL` | clinical |
| `diagnosis_code` | `VARCHAR(16) NULL` | ICD-10 code |
| `treatment_plan` | `TEXT NULL` | clinical |
| `follow_up_in_days` | `INT NULL` | `chk_medical_records_follow_up_in_days CHECK (follow_up_in_days IS NULL OR follow_up_in_days >= 0)` |
| `is_amended` | `BOOLEAN NOT NULL DEFAULT false` | cheap read flag; set `true` when the first amendment is appended (source of truth is the amendments table) |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | anchors the 24h edit window |
| `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete (clinical-legal doc; hard delete never exposed) |

**Indexes / constraints**
- `fk_medical_records_consultation_id` — `FOREIGN KEY (consultation_id) REFERENCES consultations(id)`.
- `fk_medical_records_patient_id` — `FOREIGN KEY (patient_id) REFERENCES patient_profiles(id)`.
- `fk_medical_records_doctor_id` — `FOREIGN KEY (doctor_id) REFERENCES doctor_profiles(id)`.
- `uq_medical_records_consultation_id` — **partial unique** `(consultation_id) WHERE deleted_at IS NULL`
  → **one record per consultation**; the DB is the arbiter of the concurrent-create race.
- `uq_medical_records_public_id` — unique `(public_id)` → external-id lookup (`GET/PATCH /records/{id}`).
- `idx_medical_records_patient_id` — `(patient_id) WHERE deleted_at IS NULL` → covers `fk_…_patient_id`
  **and** the `GET /patients/{id}/records` history read (no N+1).
- `idx_medical_records_doctor_id` — `(doctor_id) WHERE deleted_at IS NULL` → covers `fk_…_doctor_id` and
  the assigned-doctor's record reads.

> `is_amended` carries a `DEFAULT false` deliberately — it is a derived convenience flag, not a critical
> business column (the amendments table is the source of truth). All FK/id/clinical columns carry no
> default (CLAUDE.md §7); the service supplies `consultation_id`, `patient_id`, `doctor_id` explicitly.

### 2.2 `medical_record_amendments` (append-only)

Append-only corrections to a frozen record (ADR 0004). The base row stays authoritative; each amendment
is an immutable, attributed change that preserves prior clinical text. **No `updated_at`, no
`deleted_at`** — there is no service or SQL path that updates or deletes a row.

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external addressing |
| `record_id` | `BIGINT NOT NULL` | FK → `medical_records(id)` |
| `amended_by` | `BIGINT NOT NULL` | Identity `user_id` of the assigned doctor — a **reference**, never an FK to Identity |
| `amendment_reason` | `VARCHAR(500) NOT NULL` | why the correction was made (**required**) |
| `chief_complaint` | `TEXT NULL` | snapshot of the changed field (only what changed) |
| `examination_notes` | `TEXT NULL` | snapshot of the changed field |
| `diagnosis_text` | `TEXT NULL` | snapshot of the changed field |
| `diagnosis_code` | `VARCHAR(16) NULL` | ICD-10, if changed |
| `treatment_plan` | `TEXT NULL` | snapshot of the changed field |
| `follow_up_in_days` | `INT NULL` | `chk_medical_record_amendments_follow_up_in_days CHECK (follow_up_in_days IS NULL OR follow_up_in_days >= 0)` |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | the only timestamp; append-only |

**Indexes / constraints**
- `fk_medical_record_amendments_record_id` — `FOREIGN KEY (record_id) REFERENCES medical_records(id)`.
- `idx_medical_record_amendments_record_id` — composite `(record_id, created_at)` → covers the FK **and**
  serves `GET /records/{id}/amendments` (amendment history for one record, newest-first via
  `ORDER BY created_at DESC`). Equality (`record_id`) then range/sort (`created_at`).
- `uq_medical_record_amendments_public_id` — unique `(public_id)`.

### 2.3 `record_attachments`

Signed-URL clinical files (ADR 0006); soft-delete (sensitive clinical files; hard delete never exposed).

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external addressing; the `{aid}` path param on delete |
| `record_id` | `BIGINT NOT NULL` | FK → `medical_records(id)` |
| `file_url` | `TEXT NOT NULL` | object-storage **key**, never a raw/public URL; served only as a signed expiring URL (ADR 0006) |
| `file_type` | `VARCHAR(60) NOT NULL` | MIME type |
| `description` | `VARCHAR(200) NULL` | optional caption |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete |

**Indexes / constraints**
- `fk_record_attachments_record_id` — `FOREIGN KEY (record_id) REFERENCES medical_records(id)`.
- `idx_record_attachments_record_id` — `(record_id) WHERE deleted_at IS NULL` → covers the FK and the
  "list attachments for a record" read embedded in `GET /records/{id}` (no N+1).
- `uq_record_attachments_public_id` — unique `(public_id)`.

---

## 3. API contract

Base path `/api`. All endpoints require a valid **user** access token (RS256, verified locally against
Identity's public key — CLAUDE.md §14). External resources are addressed by `public_id` (UUID). Ownership
is resolved **server-side**; `X-User-Id`/body identity is never trusted. Controllers return DTOs, never
entities. Envelope per CLAUDE.md §16. **Every endpoint below audits** via `AuditService.record` (§4).

| # | Method | Path | Auth / ownership | Idempotency | Body DTO | Success | Response DTO |
|---|---|---|---|---|---|---|---|
| 1 | POST | `/consultations/{id}/record` | assigned doctor of the consultation | strict off; header optional | `MedicalRecordCreateDto` | `201` | `MedicalRecordResponse` |
| 2 | GET | `/records/{id}` | assigned doctor **or** the record's patient | — | — | `200` | `MedicalRecordResponse` |
| 3 | PATCH | `/records/{id}` | assigned doctor | header optional | `MedicalRecordUpdateDto` | `200` | `MedicalRecordResponse` |
| 4 | GET | `/records/{id}/amendments` | assigned doctor **or** the record's patient | — | — | `200` | `MedicalRecordAmendmentListResponse` (**array**) |
| 5 | POST | `/records/{id}/attachments/upload-url` | assigned doctor | header optional | `UploadUrlRequestDto` | `200` | `UploadUrlResponse` |
| 6 | POST | `/records/{id}/attachments` | assigned doctor | header optional | `RecordAttachmentCreateDto` | `201` | `RecordAttachmentResponse` |
| 7 | DELETE | `/records/{id}/attachments/{aid}` | assigned doctor | header optional | — | `204` | — (no body) |
| 8 | GET | `/patients/{id}/records` | self (patient) **or** a doctor who has consulted them | — | — | `200` | `MedicalRecordListResponse` (cursor-paginated) |

Idempotency: the `idempotency()` middleware (non-strict; CLAUDE.md §10) runs on every write; the
`Idempotency-Key` header is optional. Strict mode is reserved for booking/reschedule/cancel and is not
used here. `{id}` = a resource `public_id`; on `/patients/{id}/records`, `{id}` is a `patient_profiles`
`public_id`.

### 3.1 Request DTOs (`class-validator`, via `validateBody`)

**`MedicalRecordCreateDto`** — `POST /consultations/{id}/record` (all optional; clinical fields)
- `chiefComplaint?: string | null` — `@IsOptional() @IsString()`
- `examinationNotes?: string | null` — `@IsOptional() @IsString()`
- `diagnosisText?: string | null` — `@IsOptional() @IsString()`
- `diagnosisCode?: string | null` — `@IsOptional() @IsString() @MaxLength(16)` (ICD-10)
- `treatmentPlan?: string | null` — `@IsOptional() @IsString()`
- `followUpInDays?: number | null` — `@IsOptional() @IsInt() @Min(0)`

**`MedicalRecordUpdateDto`** — `PATCH /records/{id}` (same clinical fields, all optional, at least one
required) plus:
- `amendmentReason?: string` — `@IsOptional() @IsString() @IsNotEmpty() @MaxLength(500)`.
  **Required by the service when the record is ≥ 24h old** (amend path) → `400 AmendmentReasonRequired`
  if absent; ignored on the < 24h in-place edit path.
- Whitelist strips unknown keys; `patientId`/`doctorId`/`consultationId`/`isAmended` are never accepted.

**`UploadUrlRequestDto`** — `POST /records/{id}/attachments/upload-url`
- `fileType: string` — `@IsString() @IsNotEmpty()` — MIME type; must be in the allow-list
  (`application/pdf`, `image/png`, `image/jpeg`) else `400 InvalidFileType`.

**`RecordAttachmentCreateDto`** — `POST /records/{id}/attachments`
- `fileUrl: string` — `@IsString() @IsNotEmpty()` — the object-storage **key** returned by upload-url;
  server validates the key belongs to this record's namespace (§6) before recording, else
  `400 InvalidStorageKey`.
- `fileType: string` — `@IsString() @IsNotEmpty()`
- `description?: string | null` — `@IsOptional() @IsString() @MaxLength(200)`

### 3.2 Response DTOs (static `from(entity)`; controllers return DTOs)

**`MedicalRecordDto`** (`MedicalRecordResponse.data`, static `from(record, attachments?)`) — the
**clinical** shape, produced **only** on the owner/assigned-doctor path:
```
{ id: uuid (public_id), consultationId: uuid, patientId: uuid, doctorId: uuid,
  chiefComplaint|null, examinationNotes|null, diagnosisText|null, diagnosisCode|null,
  treatmentPlan|null, followUpInDays|null, isAmended: boolean,
  attachments: RecordAttachmentDto[]   // each with a fresh signedUrl
  createdAt, updatedAt }
```

**`MedicalRecordAmendmentDto`** (`MedicalRecordAmendmentListResponse.data[]`, static `from(entity)`):
```
{ id: uuid, amendedBy: int64 (Identity user_id), amendmentReason,
  chiefComplaint|null, examinationNotes|null, diagnosisText|null, diagnosisCode|null,
  treatmentPlan|null, followUpInDays|null, createdAt }
```

**`RecordAttachmentDto`** (static `from(entity, signedUrl)`):
```
{ id: uuid (public_id), signedUrl (short-lived presigned GET — computed, never stored),
  fileType, description|null, createdAt }
```

**`UploadUrlResponse.data`** — `{ uploadUrl: uri (presigned PUT), key: string }` (shared with doctors).

All wrapped in the success envelope via `sendSuccess`; `GET /patients/{id}/records` via `sendPaginated`
(cursor meta `{ nextCursor, hasMore, count }`).

### 3.3 Status & error codes per endpoint

| Endpoint | Codes |
|---|---|
| POST `/consultations/{id}/record` | `201` · `400` validation · `401` · `404 ConsultationNotFound`/cross-owner · `409 ConsultationNotCompleted` / `MedicalRecordExists` |
| GET `/records/{id}` | `200` · `401` · `404 MedicalRecordNotFound` (missing, cross-owner, **or admin**) |
| PATCH `/records/{id}` | `200` · `400` validation / `AmendmentReasonRequired` · `401` · `404 MedicalRecordNotFound` (missing / non-assigned-doctor) |
| GET `/records/{id}/amendments` | `200` · `401` · `404 MedicalRecordNotFound` (missing, cross-owner, or admin) |
| POST `/records/{id}/attachments/upload-url` | `200` · `400 InvalidFileType` · `401` · `404 MedicalRecordNotFound` |
| POST `/records/{id}/attachments` | `201` · `400 InvalidStorageKey`/validation · `401` · `404 MedicalRecordNotFound` |
| DELETE `/records/{id}/attachments/{aid}` | `204` · `401` · `404 MedicalRecordNotFound`/`RecordAttachmentNotFound` |
| GET `/patients/{id}/records` | `200` · `400` validation · `401` · `404 PatientProfileNotFound` (missing / cross-owner / non-consulted doctor) |

> **`403` is deliberately absent from the clinical read/amend paths.** Cross-owner and admin access to a
> sensitive resource returns **`404`, not `403`** (§15) so the API never confirms a record exists. The
> contract lists `403` on some record operations; this spec maps those authorization failures to `404`
> for the sensitive clinical paths and flags the divergence in [Open questions](#8-open-questions).
> `409` is used where the contract already distinguishes a non-completed consultation or an existing
> record.

---

## 4. Business rules (unit-test each)

1. **Record only for a completed consultation.** `POST /consultations/{id}/record` loads the
   consultation via the consultations service; if its status ≠ `completed` → `409
   ConsultationNotCompleted`. (§13.13.)
2. **One record per consultation.** A second create → `409 MedicalRecordExists`; the check is advisory
   in the service **and** enforced by `uq_medical_records_consultation_id` — a unique violation from a
   concurrent create is caught and mapped to `409`, never a `500`. (medical-records.md §1.)
3. **Only the assigned doctor writes/amends.** The writer must equal the consultation's assigned
   `doctor_id` (resolved from the consultation, not the request). Any other caller — including a doctor
   who consulted the same patient elsewhere — cannot create, edit, or amend, and gets `404` (not `403`).
   (§13.14; medical-records.md §2.)
4. **Edit < 24h, amend ≥ 24h (append-only, never overwrite).** `PATCH /records/{id}`:
   - **< 24h** since `created_at`: update the changed clinical fields on `medical_records` in place.
   - **≥ 24h**: the base clinical fields **freeze**; the changed fields are written as a **new
     `medical_record_amendments` row** (`amendment_reason` required → `400 AmendmentReasonRequired` if
     absent), `medical_records.is_amended` is set `true`, and `updated_at` bumped — all in **one
     service-owned transaction**. Prior clinical text is never lost. The 24h boundary is computed with
     `pkg/utils/time.ts`, never inline ms math. (§13.15; ADR 0004.)
5. **Patients read, never write.** The record's patient can `GET /records/{id}`,
   `GET /records/{id}/amendments`, and `GET /patients/{id}/records` for `{id} = self`, but has **no**
   write/amend/attachment path — those are structurally doctor-only. (§13.16; medical-records.md §4.)
6. **Admins never see clinical notes.** No admin-role path produces the clinical DTO; an admin hitting a
   clinical route resolves ownership as neither patient nor assigned doctor → `404`. The clinical
   response shape is emitted only on the owner/assigned-doctor code paths. (§13.19, §15;
   medical-records.md §5.)
7. **Cross-owner access returns `404`, not `403`.** Ownership is a **scoped query** in the service
   (`WHERE public_id = :id AND (patient_id = :me OR doctor_id = :meDoctor) AND deleted_at IS NULL`);
   an empty result → `404`, never a fetch-then-compare that could leak existence. (§15;
   `rbac-ownership-guard`.)
8. **Doctor↔consulted-patient check.** `GET /patients/{id}/records` for a doctor caller returns records
   only where the doctor is the record's assigned doctor (i.e. patients they have actually consulted),
   verified by a real query — never by role alone. A doctor with no consultation of that patient → `404
   PatientProfileNotFound`. (§13.18; `rbac-ownership-guard`.)
9. **Every access is audited; audit failure fails the access.** Every endpoint calls
   `AuditService.record({ actorUserId: req.user.id, action, entityType:'medical_record'|'record_attachment',
   entityId, metadata:{ recordId, consultationId?, patientId?, attachmentId? } })`:
   - **Reads** (`GET /records/{id}`, `/amendments`, `/patients/{id}/records`): call `record(entry)`
     (autonomous) and **`await` it before returning** the clinical payload — if it rejects, the read
     fails (`500 AuditWriteFailed`).
   - **Writes** (create, amend/edit, add/remove attachment): call `record(entry, trx)` **inside** the
     service transaction so the audit row and the clinical write commit or roll back together.
   Metadata is **ids/context only — never clinical content or PII** (§8, §15; audit/spec §4 rule 3).
   Actions use the `audit` enums: `record.create`, `record.read`, `record.update`, `record.amend`,
   `record.attachment.add`, `record.attachment.remove` (audit/spec Appendix).
10. **Attachments by key, signed URLs only.** `upload-url` mints a presigned PUT + namespaced key
    (`record-attachments/{recordPublicId}/{uuid}.{ext}`); `POST …/attachments` validates the key is in
    that namespace (`400 InvalidStorageKey`) then stores it; responses expose a freshly-minted
    short-lived `signedUrl`; `DELETE …/{aid}` soft-deletes. Raw keys/URLs are **never logged** (§15;
    ADR 0006).
11. **Soft-delete only.** Records and attachments are soft-deleted (`deleted_at`); reads filter
    `deleted_at IS NULL`; hard delete is never exposed (§13.22).

---

## 5. Error codes

Stable `AppError` instances in `src/app/records/errors.ts` (`code` = the name; §16 envelope). Guard /
shared errors (`Unauthorized`, `ValidationError`, `AuditWriteFailed`) come from `lib/*` / the audit
module and are listed for completeness.

| ErrorName | HTTP | When |
|---|---|---|
| `ConsultationNotCompleted` | 409 | `POST …/record` when the consultation status ≠ `completed` |
| `MedicalRecordExists` | 409 | A record already exists for the consultation (service check or unique violation) |
| `MedicalRecordNotFound` | 404 | Record missing, soft-deleted, **or** the caller is not its patient/assigned doctor (cross-owner + admin) |
| `AmendmentReasonRequired` | 400 | `PATCH …` on a ≥ 24h record without `amendmentReason` |
| `RecordAttachmentNotFound` | 404 | `DELETE …/{aid}` when the attachment is missing/soft-deleted/not on this record |
| `InvalidFileType` | 400 | `upload-url` `fileType` not in the MIME allow-list |
| `InvalidStorageKey` | 400 | `attachments` `fileUrl` key not in the record's namespace |
| `ConsultationNotFound` | 404 | `POST …/record` when the consultation is missing or not the caller's |
| `PatientProfileNotFound` | 404 | `GET /patients/{id}/records` when missing / cross-owner / non-consulted doctor |
| `AuditWriteFailed` | 500 | The blocking audit write failed → the clinical access fails (from `audit`) |
| `Unauthorized` | 401 | No/invalid user JWT (from `lib/auth`) |
| `ValidationError` | 400 | Body/query DTO validation failure (`validateBody`) |

Every response uses the envelope `{ success:false, error:{ code, message, correlationId } }`.

---

## 6. Security

- **Auth** — RS256 user JWT verified locally (Identity public key); the acting user is the verified JWT
  subject. `X-User-Id`/body identity is **never** trusted (CLAUDE.md §14–15; `rbac-ownership-guard`).
- **RBAC + ownership on every endpoint, deny-by-default** — two checks, always:
  1. **Role** from the JWT (`patient | doctor | admin`).
  2. **Ownership** resolved server-side by a scoped query — patient-owner (`patient_id = me`) or assigned
     doctor (`doctor_id = my doctor_profile`). Admin resolves to neither on clinical routes ⇒ `404`.
  Writes/amendments/attachments are **assigned-doctor-only**; patients are read-only on clinical data.
- **Admins never read clinical notes** — a hard exclusion (§13.19). The clinical DTO is produced only on
  the owner/assigned-doctor paths; there is no admin clinical route and no clinical field on any
  admin-reachable or `/internal/*` response (medical-records.md §5).
- **Cross-owner → `404`, not `403`** — never leak the existence of a record you may not see (§15).
- **Every clinical access audited (blocking)** — see §4 rule 9; a failed audit fails the access. Audit
  `metadata` is ids/context only — never clinical text, diagnoses, notes, names, or emails (§8, §15).
- **Files (ADR 0006)** — bucket private + encrypted; Care stores only the key. Uploads go **direct
  client → storage** via a short-lived presigned PUT; downloads are short-lived presigned GET minted per
  request for the owner/assigned-doctor only. Raw storage URLs/keys **never** appear in logs or an
  unauthenticated response. Reuses the `lib/storage` `StoragePresigner` (doctors/spec §6) with key
  namespace `record-attachments/{recordPublicId}/{uuid}.{ext}`.
- **No clinical data / PII in logs** (CLAUDE.md §8) — the audit trail, not the log stream, is the record
  of clinical access.
- **Rate limiting** — `upload-url` is an abuse-prone write; apply the platform rate limiter (the pattern
  used on doctor `upload-url`). Other record endpoints are authenticated + ownership-scoped and low-volume.

---

## 7. Out of scope (this module)

- **Consultation lifecycle** (`booked→…→completed`, join/start/complete) — the `consultations` module
  (US4). Records only *read* that a consultation is `completed`.
- **Patient profile CRUD** (`GET/PATCH /patients/me`, `patient_profiles` allergies/chronic conditions) —
  the `patients` module (US4). Records only reads the patient owner.
- **The audit writer / query surface** — the `audit` module (US1) owns `AuditService` and
  `GET /audit-logs`; records is a **consumer**.
- **`lib/storage` presigner internals** — introduced by `doctors`/US1 (ADR 0006); records reuses it.
- **Help content and the internal doctor-summary** (`GET /internal/doctors/:userId/summary`) — separate
  US5 slices; the summary carries **no clinical fields**.
- **Any "as-amended" merged clinical view** — the API returns the base record plus a separate amendment
  list; merging base + amendments into one rendered view is a client/read concern, not a stored shape.
- **Platform-altitude concerns** (authentication/account state → Identity; payments; the video provider;
  capacity/deployment/NFR) — the hub (`../vcare-hub/`) and CLAUDE.md §19.

---

## 8. Open questions

1. **`403` vs `404` on the contract's record operations.** The contract lists `403 Forbidden` on
   `POST /consultations/{id}/record`, `PATCH /records/{id}`, `/amendments`, and the attachment
   operations. CLAUDE.md §15 and `rbac-ownership-guard` mandate **`404` (not `403`)** for cross-owner /
   admin access to a sensitive clinical resource. This spec returns `404` on those sensitive paths and
   keeps `403` only where the resource is legitimately visible but the *action* is forbidden (none such
   here on clinical reads). **Needs a human call:** update the contract to drop `403` from the sensitive
   clinical paths (recommended, aligns with §15), or keep `403` for a narrower authorization case?
2. **Amendments list: array vs pagination.** PRD decision #7 mandates an **array, newest first**, and
   the contract now uses `MedicalRecordAmendmentListResponse` (a plain array, no cursor meta) — added
   with this build. CLAUDE.md §9 says *all* lists are cursor-paginated. Amendments are rare and bounded
   per record, so the array is defensible (as with the doctors application `documents` array), but this
   is a deliberate exception. **Confirm** the array shape stands, or add cursor pagination + `meta`.
3. **`GET /patients/{id}/records` `sortBy` allow-list (decision #6).** Decision #6 mandates a
   per-list `sortBy` allow-list; the contract's `MedicalRecordListResponse` list declares standard
   cursor params. Spec assumes a fixed `created_at DESC, id DESC` keyset (the only indexed sort) unless
   the contract adds a `sortBy` — same posture as the `audit` spec. Confirm.
4. **Numeric vs UUID Identity `user_id`.** Same platform-wide mismatch flagged in doctors/spec §8:
   `amended_by` / `doctor_profiles.user_id` are `BIGINT`, but the JWT `sub` is documented as Identity's
   UUID. Spec assumes a numeric Identity user id is available from the verified token; a human must
   confirm the source (numeric claim vs UUID columns). Not resolved here.

---

## 9. As-built

Implemented under `src/app/records/` (CLAUDE.md §5 skeleton) + three raw-SQL migrations
(`20260728004010_create_medical_records`, `…004011_create_medical_record_amendments`,
`…004012_create_record_attachments`). Unit tests in `tests/unit/records/` (RecordsService +
RecordsPortAdapter, 28 cases). `npm run typecheck` clean.

**Deferred wiring (reconciler-owned — this module may not edit `lib/di/container.ts` / `src/routes.ts`):**
- `registerRecords(container)` (`src/app/records/register.ts`) — binds `RECORDS_SERVICE`,
  `RECORDS_CONTROLLER`, `RECORDS_PORT_ADAPTER`, a `STORAGE_PRESIGNER` instance, and **rebinds**
  `PATIENT_TOKENS.RecordsPort → RecordsPortAdapter` (replaces the reconciler's "unbound → 501").
  Must run AFTER `registerConsultations`, `registerDoctors`, and the `AuditService` registration.
- Routers: mount `recordsRoutes` at `/records` and `consultationRecordRoutes` at `/consultations`
  (the `POST /:id/record` create). `GET /patients/{id}/records` is already served by the `patients`
  router; it only needed the `RECORDS_PORT` rebind above.

**Decisions / deviations for review:**
- **`GET /patients/{id}/records` — treating-physician history read, now audited (RESOLVED).** This
  endpoint intentionally returns the patient's **FULL medical-record history** to a treating
  (consulted) doctor — an explicit "treating physician sees history" decision (access gated by
  `PatientService.assertRecordAccess`: self OR a doctor with a consultation relationship; cross-owner
  → 404). Because that disclosure is a clinical access, it is audited like every other record read:
  the `RecordsPort.listForPatient` signature now carries `actorUserId` (the verified JWT subject,
  threaded `PatientController → RecordsPortAdapter → RecordsService`), and `RecordsService.listForPatient`
  `await`s an `records.listed` audit entry (`entityType=medical_record`, `entityId=patientId`,
  `metadata={count}`) BEFORE returning — a failed audit fails the read (CLAUDE.md §13, rule 9). All
  eight record surfaces are now fully audited. (Supersedes the earlier "audit gap" note: the actor is
  threaded through the port rather than audited at the patients seam.)
- **`upload-url` audited as `record.attachment.add`** (metadata `{recordId}`, no `attachmentId`) — the
  audit enums (owned by the `audit` module) expose no dedicated upload-url action.
- Open questions §8 (403→404 mapping, amendments-as-array, fixed `created_at DESC` keyset) implemented
  as the spec resolves them; still flagged for a human contract call.

---

### Appendix — module skeleton (CLAUDE.md §5)

Files under `src/app/records/` (register service + controller in `lib/di/container.ts`, mount routes in
`src/routes.ts`):

| File | Contents |
|---|---|
| `entity/medical-record.entity.ts` | `MedicalRecord` plain class, `constructor(Partial<MedicalRecord>)`, no decorators/DB. |
| `entity/medical-record-amendment.entity.ts` | `MedicalRecordAmendment` plain class. |
| `entity/record-attachment.entity.ts` | `RecordAttachment` plain class. |
| `dto/medical-record-create.dto.ts` | request DTO — `class-validator` clinical fields. |
| `dto/medical-record-update.dto.ts` | request DTO — clinical fields + optional `amendmentReason`. |
| `dto/record-attachment-create.dto.ts` | request DTO — `fileUrl`, `fileType`, `description?`. |
| `dto/upload-url-request.dto.ts` | request DTO — `fileType` (MIME allow-list). (Shared shape with doctors; reuse if factored to `lib`.) |
| `dto/medical-record-response.dto.ts` | `MedicalRecordDto` static `from(record, attachments?)` — clinical shape (owner/assigned-doctor only). |
| `dto/medical-record-amendment-response.dto.ts` | `MedicalRecordAmendmentDto` static `from(entity)`. |
| `dto/record-attachment-response.dto.ts` | `RecordAttachmentDto` static `from(entity, signedUrl)`. |
| `repository/medical-record.repository.ts` | exported **functions**, each `conn: Knex = db`; `MEDICAL_RECORD_COLUMNS` + `toEntity`; **never `SELECT *`**. Scoped-ownership finders (`findByPublicIdForActor`), create, in-place edit, mark-amended. |
| `repository/medical-record-amendment.repository.ts` | `insertAmendment(conn)` + `listByRecordId(recordId, conn)` (`ORDER BY created_at DESC`). Append-only — INSERT + SELECT only. |
| `repository/record-attachment.repository.ts` | insert / list-by-record / soft-delete-by-public-id. |
| `service/records.service.ts` | `@injectable() RecordsService` — owns transactions, the 24h edit-vs-amend branch, ownership resolution, the completed-consultation + assigned-doctor checks, the blocking audit calls, and `lib/storage` presigning. Registered in `container.ts`. Injects the consultations service, `AuditService`, `STORAGE_PRESIGNER`. |
| `controller/records.controller.ts` | `@injectable()`, arrow methods; validate → service → DTO → `sendSuccess`/`sendPaginated`; `catch(err){next(err)}`. |
| `routes.ts` | wire `authenticate` + `idempotency()` (writes) to the eight operations; controller resolved from DI. Mounted under `/consultations`, `/records`, `/patients` in `src/routes.ts`. |
| `enums.ts` | no new persisted enum (clinical fields are free text; `diagnosis_code` is ICD-10 text). MIME allow-list constant lives here or in `lib/storage`. |
| `errors.ts` | exported `AppError` instances — the §5 table. |
| `types.ts` | `MedicalRecordRow`, `AmendmentInput`, `RecordOwnerContext`, `RecordAttachmentRow`, etc. — no inline types in service/controller/repo (§6). |
