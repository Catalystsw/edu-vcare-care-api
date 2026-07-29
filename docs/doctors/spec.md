---
title: "Doctors module — Spec (onboarding & self-service)"
owner: care-team
service: care-service
module: doctors
status: implemented
diataxis: reference
last_verified: 2026-07-28
tags: [module, doctors, onboarding, self-service, presigned-urls, spec]
related:
  - brainstorm
  - ../prd/phase-1
  - ../architecture/data-model
  - ../architecture/security-and-privacy
  - ../adr/0006-file-storage-presigned-urls
  - ../../contracts/openapi.yaml
---

# Doctors — Spec (onboarding & self-service half · US1)

> **Contract is the source of truth.** This spec mirrors the `doctors` tag (onboarding half) of
> [`contracts/openapi.yaml`](../../contracts/openapi.yaml); on any divergence the contract wins and the
> gap is recorded under [Open questions](#8-open-questions).
> **Discovery (`GET /doctors`, `/doctors/{id}`, `/doctors/{id}/slots`) is OUT OF SCOPE here** — it ships
> in **US3** and extends this same module (schema + DTOs below are built to carry it).

---

## 1. Overview

The `doctors` module owns a doctor's **credential profile and its verification lifecycle** inside Care.
This slice covers **onboarding + self-service**: a user applies to become a doctor, edits their own
profile, toggles whether they are accepting patients, uploads verification documents via presigned
object-storage URLs (ADR 0006), and reads back their own application with document links.

**Owns (tables):** `doctor_profiles`, `verification_documents`.
**Reusable infra introduced here:** `lib/storage` — a presigner for upload/download URLs (§6, ADR 0006),
consumed later by `record_attachments` too.

**Key principles**
- **One profile per Identity user** — enforced by a partial unique index (`WHERE deleted_at IS NULL`).
- **`user_id` is a cross-service reference, never an FK** — Care never reads Identity's DB (CLAUDE.md §1).
- **Ownership is resolved server-side** from the verified JWT subject → the caller's own profile; never
  from a request field or `X-User-Id` (CLAUDE.md §15, PRD decision #1).
- **External addressing by `public_id` (UUID)**; numeric ids are internal only (PRD decision #8).
- **`verification_status` transitions are admin-driven** (US2 / Cases 1 & 3) — apply only ever sets the
  initial `pending` state; self-service can never promote to `verified`/`suspended`.
- **Credential files never transit responses or logs** — stored by key, served as signed expiring URLs.

**Dependencies**
- `specialties` module (US1) — `specialtyIds` on apply link to `doctor_specialties` (the join table is
  owned by the `specialties`/`doctors` seam; if `specialties` is not yet built, `specialtyIds` is
  accepted but linkage is deferred — see [Open questions](#8-open-questions)).
- `audit` writer (US1) — document upload/record is an auditable credential-file access (§4, §6).
- `lib/auth` (`authenticate`), `lib/idempotency`, `lib/validation`, `lib/http` (bootstrap, in place).

---

## 2. Database schema

Raw-SQL knex migration (CLAUDE.md §7, `write-migration` skill). Append-only; every index comments the
query path it serves. `TIMESTAMPTZ` UTC throughout; soft-delete on both tables; money `INT` minor units;
no default on `verification_status`/`is_accepting_patients`/`status` (set explicitly by the service).

### 2.1 `doctor_profiles`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external addressing (PRD #8) |
| `user_id` | `BIGINT NOT NULL` | Identity user reference — **not an FK** (cross-service) |
| `headline` | `VARCHAR(160) NOT NULL` | professional headline |
| `bio` | `TEXT NULL` | |
| `years_experience` | `INT NOT NULL` | `chk_doctor_profiles_years_experience CHECK (years_experience >= 0)` |
| `languages` | `TEXT[] NOT NULL` | ISO language codes; searchable (GIN) |
| `consultation_fee` | `INT NOT NULL` | **minor units**; `chk_doctor_profiles_consultation_fee CHECK (consultation_fee >= 0)` |
| `currency` | `VARCHAR(3) NOT NULL` | ISO 4217 |
| `default_slot_minutes` | `INT NOT NULL` | `chk_doctor_profiles_default_slot_minutes CHECK (default_slot_minutes > 0)`; fallback slice — real duration comes from `consultation_types` |
| `timezone` | `VARCHAR(64) NOT NULL` | **IANA tz, authoritative** for schedule math (validated in the DTO) |
| `verification_status` | `VARCHAR(16) NOT NULL` | `chk_doctor_profiles_verification_status CHECK (verification_status IN ('pending','under_review','verified','rejected','suspended'))`; **no default** |
| `is_accepting_patients` | `BOOLEAN NOT NULL` | **no default**; apply sets `false` |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete |

**Indexes / constraints**
- `uq_doctor_profiles_user_id` — **partial unique** `(user_id) WHERE deleted_at IS NULL` → enforces
  *one active profile per user*; the DB is the arbiter of the concurrent-apply race.
- `uq_doctor_profiles_public_id` — unique `(public_id)` → external-id lookup + uniqueness.
- `idx_doctor_profiles_verification_status` — `(verification_status) WHERE deleted_at IS NULL` → US3
  eligibility filter on the search hot path.
- `idx_doctor_profiles_languages_gin` — **GIN** `(languages)` → US3 language `&&`/`@>` filter.

> `verification_status` and `is_accepting_patients` carry **no DB default** (CLAUDE.md §7 — critical
> columns). The service supplies both explicitly on apply.

### 2.2 `verification_documents`

| Column | Type | Constraints / notes |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external addressing |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `type` | `VARCHAR(16) NOT NULL` | `chk_verification_documents_type CHECK (type IN ('license','id','degree'))` |
| `file_url` | `TEXT NOT NULL` | object-storage **key**, never a raw/public URL; served only as a signed expiring URL (ADR 0006) |
| `status` | `VARCHAR(16) NOT NULL` | `chk_verification_documents_status CHECK (status IN ('pending','approved','rejected'))`; **no default**; recorded as `pending` |
| `reviewed_by` | `BIGINT NULL` | Identity user_id of the admin reviewer (set in US2) |
| `review_note` | `TEXT NULL` | reviewer note (US2) |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete — sensitive credential files; hard delete never exposed |

**Indexes / constraints**
- `fk_verification_documents_doctor_id` — `FOREIGN KEY (doctor_id) REFERENCES doctor_profiles(id)`.
- `idx_verification_documents_doctor_id` — `(doctor_id) WHERE deleted_at IS NULL` → covers the FK and the
  "list a doctor's documents for the application view" path (no N+1).
- `uq_verification_documents_public_id` — unique `(public_id)`.

---

## 3. API contract

Base path `/api`. All endpoints require a valid **user** access token (RS256, verified locally against
Identity's public key). Ownership on `/doctors/me/*` = the caller **owns the profile**, resolved
server-side by `user_id` from the JWT; a caller without a profile gets `404` (not `403`). Controllers
return DTOs, never entities. Envelope per CLAUDE.md §16.

Role guard note: **apply** is open to any authenticated user (a `patient`-role user becomes a doctor by
owning a verified profile — PRD #1), so `/doctors/me/*` guards on **profile ownership**, not on a
`doctor` role claim (a `pending` applicant is still role `patient`).

| # | Method | Path | Auth | Idempotency | Body DTO | Success | Response DTO |
|---|---|---|---|---|---|---|---|
| 1 | POST | `/doctors/apply` | authenticated user | middleware on (header optional) | `DoctorApplyDto` | `201` | `DoctorResponseDto` |
| 2 | GET | `/doctors/me` | profile owner | — | — | `200` | `DoctorResponseDto` |
| 3 | PATCH | `/doctors/me` | profile owner | middleware on (header optional) | `DoctorUpdateDto` | `200` | `DoctorResponseDto` |
| 4 | POST | `/doctors/me/documents/upload-url` | profile owner | middleware on (header optional) | `UploadUrlRequestDto` | `200` | `UploadUrlResponseDto` |
| 5 | POST | `/doctors/me/documents` | profile owner | middleware on (header optional) | `VerificationDocumentCreateDto` | `201` | `VerificationDocumentResponseDto` |
| 6 | GET | `/doctors/me/application` | profile owner | — | — | `200` | `DoctorApplicationResponseDto` |

Idempotency uses `idempotency()` (non-strict; CLAUDE.md §10) — the middleware runs on every write; the
`Idempotency-Key` header is optional (per the contract's `IdempotencyKey` parameter). Strict mode is
reserved for booking/reschedule/cancel and is **not** used here.

### 3.1 Request DTOs (`class-validator`)

**`DoctorApplyDto`** — `POST /doctors/apply`
- `headline: string` — `@IsString() @IsNotEmpty() @MaxLength(160)`
- `bio?: string | null` — `@IsOptional() @IsString()`
- `yearsExperience: number` — `@IsInt() @Min(0)`
- `languages: string[]` — `@IsArray() @ArrayNotEmpty() @IsString({each:true})`
- `consultationFee: number` — `@IsInt() @Min(0)` (minor units)
- `currency: string` — `@IsString() @Length(3,3)` (ISO 4217, uppercased server-side)
- `defaultSlotMinutes: number` — `@IsInt() @Min(1)`
- `timezone: string` — `@IsString()` + IANA validity check (`Intl`/tz helper; reject `400` if not a
  valid IANA zone)
- `specialtyIds?: string[]` — `@IsOptional() @IsArray() @IsUUID('4',{each:true})`

**`DoctorUpdateDto`** — `PATCH /doctors/me` (all optional; partial update — at least one field required)
- `headline?`, `bio?`, `yearsExperience?`, `languages?`, `consultationFee?`, `currency?`,
  `defaultSlotMinutes?`, `timezone?` — same rules as apply, each `@IsOptional()`
- `isAcceptingPatients?: boolean` — `@IsOptional() @IsBoolean()`
- **Not updatable via this DTO:** `verificationStatus`, `userId`, `publicId` (whitelist strips unknown
  keys; presence of any is ignored, never applied).

**`UploadUrlRequestDto`** — `POST /doctors/me/documents/upload-url`
- `fileType: string` — `@IsString() @IsNotEmpty()` — MIME type; must be in the allow-list
  (`application/pdf`, `image/png`, `image/jpeg`) else `400 InvalidFileType`.

**`VerificationDocumentCreateDto`** — `POST /doctors/me/documents`
- `type: DocumentType` — `@IsEnum(DocumentType)` (`license | id | degree`)
- `fileUrl: string` — `@IsString() @IsNotEmpty()` — the object-storage **key** returned by upload-url;
  server validates the key belongs to this doctor's namespace (§6) before recording.

### 3.2 Response DTOs

**`DoctorDto`** (`DoctorResponseDto.data`, static `from(entity, specialties?)`)
```
{ id: uuid (public_id), userId: int64, headline, bio|null, yearsExperience,
  languages: string[], consultationFee: int (minor units), currency,
  defaultSlotMinutes, timezone, verificationStatus, isAcceptingPatients,
  specialties: Specialty[], createdAt }
```

**`VerificationDocumentDto`** (static `from(entity, signedUrl)`)
```
{ id: uuid, type, signedUrl (short-lived presigned GET — computed, never stored),
  status, reviewNote|null, createdAt }
```

**`DoctorApplicationDto`** (`DoctorApplicationResponseDto.data`)
```
{ doctor: DoctorDto, documents: VerificationDocumentDto[] }   // each with a fresh signedUrl
```

**`UploadUrlResponseDto.data`** — `{ uploadUrl: uri (presigned PUT), key: string }`

All wrapped in the success envelope `{ success:true, data, meta? }` via `sendSuccess`.

### 3.3 Status & error codes per endpoint

| Endpoint | Codes |
|---|---|
| POST `/doctors/apply` | `201` · `400` validation · `401` · `409 DoctorProfileExists` |
| GET `/doctors/me` | `200` · `401` · `404 DoctorProfileNotFound` |
| PATCH `/doctors/me` | `200` · `400` · `401` · `404 DoctorProfileNotFound` |
| POST `/doctors/me/documents/upload-url` | `200` · `400 InvalidFileType` · `401` · `404 DoctorProfileNotFound` |
| POST `/doctors/me/documents` | `201` · `400 InvalidStorageKey`/validation · `401` · `404 DoctorProfileNotFound` |
| GET `/doctors/me/application` | `200` · `401` · `404 DoctorProfileNotFound` |

> None of these are cursor-paginated (no list surface in the onboarding half). The `documents` array in
> the application view is bounded by document count for one doctor, returned in full. The paginated list
> surface (`GET /doctors` search, `GET /admin/applications`) arrives in US3/US2.

---

## 4. Business rules (unit-test each)

1. **One profile per user.** Apply fails with `409 DoctorProfileExists` if the caller already owns a
   non-deleted profile. The check is advisory in the service **and** enforced by
   `uq_doctor_profiles_user_id` — a unique-violation from a concurrent apply is caught and mapped to
   `409`, never a `500`.
2. **Apply sets the initial state.** A new profile is created with `verification_status = 'pending'` and
   `is_accepting_patients = false`. Self-service can **never** set `verified`, `under_review`,
   `rejected`, or `suspended` — those are admin-driven (US2, Cases 1 & 3).
3. **Ownership on every `/doctors/me/*` route.** The service loads the profile by the JWT subject's
   `user_id`; if none exists it returns `404 DoctorProfileNotFound`. A caller can only ever read/edit
   **their own** profile, documents, and application; there is no path to another user's profile in this
   half (cross-owner access is structurally impossible — there is no `:id` parameter).
4. **`isAcceptingPatients` is freely togglable** by the owner via `PATCH /doctors/me`, independent of
   `verification_status`. (Search eligibility in US3 additionally requires `verified`, so toggling it
   `true` while `pending` has no discovery effect but is permitted and persisted.)
5. **`verificationStatus` is immutable via self-service.** `DoctorUpdateDto` has no `verificationStatus`
   field; any client-supplied value is stripped by the validation whitelist and never written.
6. **Documents are recorded by key, served as signed URLs.** `POST /doctors/me/documents` stores only
   the object-storage key in `file_url` with `status = 'pending'`; responses expose a freshly-minted
   short-lived `signedUrl`, computed per request. The raw key and the signed URL are **never logged**
   (CLAUDE.md §8, §15; ADR 0006). Recording a document is an audited credential-file access (audit
   writer).
7. **The recorded key must belong to the caller.** `fileUrl` is validated to match the caller's document
   namespace (`verification-documents/{doctorPublicId}/…`, §6) before insert — else `400
   InvalidStorageKey`. This prevents a doctor from recording another doctor's (or an arbitrary) key.
8. **`currency` normalization / `timezone` validity.** `currency` is uppercased; `timezone` must be a
   valid IANA zone (rejected `400` otherwise) — it is authoritative for later schedule math (US3).
9. **All-or-nothing apply.** Profile creation and any `doctor_specialties` linkage are a single
   service-owned transaction; a failure rolls back both (no orphaned profile without its declared
   specialties, and vice-versa).

---

## 5. Error codes

Stable `AppError` instances (CLAUDE.md §5.9, `app/doctors/errors.ts`). `code` = the name; status as shown.

| ErrorName | HTTP | When |
|---|---|---|
| `DoctorProfileExists` | 409 | Apply when the caller already owns a non-deleted profile |
| `DoctorProfileNotFound` | 404 | Any `/doctors/me/*` when the caller owns no profile |
| `InvalidFileType` | 400 | `upload-url` `fileType` not in the MIME allow-list |
| `InvalidStorageKey` | 400 | `documents` `fileUrl` key not in the caller's namespace |
| `InvalidTimezone` | 400 | `timezone` is not a valid IANA zone |

Shared/bootstrap errors also apply: `ValidationError` (400, `validateBody`), `NotAuthenticated` (401,
`authenticate`), `Forbidden` (403, `restrictTo` — not used on these routes but present in the stack).
Every response uses the envelope `{ success:false, error:{ code, message, correlationId } }`.

---

## 6. Security

- **Auth** — RS256 user JWT verified locally (Identity public key); the acting user is the verified JWT
  subject. `X-User-Id` and any client-supplied identity are **never** trusted (CLAUDE.md §14–15).
- **Ownership** — resolved server-side by `user_id`; no `:id` on any onboarding route, so cross-owner
  access is not expressible. (In US2/US3, cross-owner sensitive access returns `404`, not `403`.)
- **File handling (ADR 0006)** — the bucket is **private + encrypted**; Care stores only the key. Uploads
  go **direct client → storage** via a short-lived presigned PUT; downloads are short-lived presigned
  GET (`signedUrl`) minted per request for the owner only. **Raw storage URLs and keys never appear in
  logs or in an unauthenticated response.** Every credential-file access (mint upload URL, record, mint
  download URL) is audited.
- **`lib/storage` presigner interface** (reusable; config-driven; a stub/local signer is acceptable for
  the Phase-1 course build **provided the interface matches ADR 0006**). Inline types live in
  `lib/storage/types.ts` (CLAUDE.md §6):

  ```ts
  // lib/storage/types.ts
  export interface PresignUploadInput {
    key: string;            // caller-namespaced object key
    contentType: string;    // MIME; binds the presigned PUT
    expiresInSeconds?: number;
  }
  export interface PresignUploadResult { uploadUrl: string; key: string; }
  export interface PresignDownloadInput { key: string; expiresInSeconds?: number; }

  // lib/storage/storage.presigner.ts
  export interface StoragePresigner {
    // Mint a short-lived presigned PUT + return the object key.
    presignUpload(input: PresignUploadInput): Promise<PresignUploadResult>;
    // Mint a short-lived presigned GET for an authorized viewer (never stored).
    presignDownload(input: PresignDownloadInput): Promise<string>;
    // Build a caller-namespaced key; the service owns namespacing, not the client.
    buildKey(prefix: string, ownerPublicId: string, ext: string): string;
  }
  ```

  - **Key namespace:** `verification-documents/{doctorPublicId}/{uuidv4}.{ext}` — the service builds the
    key in `upload-url` and returns it; `documents` re-validates the recorded `fileUrl` against this
    namespace (rule 7).
  - **DI:** registered under a `STORAGE_PRESIGNER` symbol (`lib/di/tokens.ts` + `container.ts`).
  - **Env (zod, no defaults on secrets, CLAUDE.md §8):** `STORAGE_BUCKET`, `STORAGE_REGION`,
    `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`, `STORAGE_UPLOAD_URL_TTL_SECONDS`,
    `STORAGE_DOWNLOAD_URL_TTL_SECONDS`, optional `STORAGE_ENDPOINT` (local/stub). TTLs via
    `pkg/utils/time.ts`, never inline ms math.
- **Rate limiting** — apply and `upload-url` are abuse-prone write endpoints; apply the platform rate
  limiter (public-search limiter pattern) to `POST /doctors/apply` and `POST /doctors/me/documents/upload-url`.
- **Validation** — every body through `validateBody(Dto)` with whitelist (strips unknown keys, so
  privileged fields like `verificationStatus` can never be injected).
- **No PII/credential data in logs** (CLAUDE.md §8). Audit metadata is ids/context only.

---

## 7. Out of scope (this module / this slice)

- **Discovery** — `GET /doctors`, `GET /doctors/{id}`, `GET /doctors/{id}/slots`, eligibility-filtered
  search, Identity name hydration (Case 2), slot computation → **US3** (extends this module).
- **Admin verification & suspension** — `verification_status` transitions to `under_review`, `verified`,
  `rejected`, `suspended`; `reviewed_by`/`review_note` population; Identity Cases 1 & 3 → **US2**
  (`admin` module + `lib/identity-client`).
- **Scheduling** — working hours, exceptions, consultation types → `schedules` module (US3).
- Platform-altitude concerns (authentication/account state → Identity; payments; the video provider;
  capacity/deployment/NFR) — see the hub (`../vcare-hub/`) and CLAUDE.md §19.

---

## 8. Open questions

1. **`user_id` numeric vs JWT `sub` (UUID).** The contract's `Doctor.userId` is `int64` and
   `doctor_profiles.user_id` is `BIGINT`, but `lib/auth/types.ts` documents the JWT `sub`/`userId` claim
   as Identity's **public UUID**. Care needs a stable numeric Identity user id to store and match on. Two
   contradicting shapes exist; **a human must confirm** the source: either (a) the access token carries a
   numeric id claim in addition to the UUID `sub`, or (b) `doctor_profiles.user_id` should be the UUID
   (contract + data-model would then change). Spec assumes (a) — a numeric Identity user id is available
   from the verified token — and flags the mismatch rather than inventing a resolution.
2. **`doctor_specialties` availability in US1.** `specialtyIds` on apply implies a `doctor_specialties`
   join table owned alongside the `specialties` module. If `specialties` lands after this module in the
   US1 order, should apply (a) reject `specialtyIds` until specialties exist, or (b) accept and defer
   linkage? Spec assumes the `specialties` module is available first (per the US1 module list) and apply
   links inside its transaction.
3. **Idempotency parameter on `/doctors/me/documents`.** CLAUDE.md §10 mandates the idempotency
   middleware on all writes, but the contract documents the `IdempotencyKey` parameter only on
   `/doctors/apply`. Spec runs the (non-strict) middleware on all writes and treats the missing OpenAPI
   annotation as a documentation gap — **confirm** whether the contract should add the parameter to the
   document-record and upload-url operations.

---

## 9. As-built

_Implemented 2026-07-28 (onboarding & self-service half · US1). Verified via
`npx jest tests/unit/doctors` — 3 suites, 39 unit cases green._

**Migrations** (`src/migrations/`)
- `20260728001000_create_doctor_profiles.ts` — `uq_doctor_profiles_user_id` (partial,
  `WHERE deleted_at IS NULL`), `uq_doctor_profiles_public_id`,
  `idx_doctor_profiles_verification_status` (partial), `idx_doctor_profiles_languages_gin` (GIN),
  three CHECKs + verification_status CHECK, soft-delete. Critical columns carry no default.
- `20260728001001_create_verification_documents.ts` — `fk_verification_documents_doctor_id`
  + covering `idx_verification_documents_doctor_id` (partial), `uq_verification_documents_public_id`,
  type/status CHECKs, soft-delete.

**Reusable infra** (`src/lib/storage/`)
- `types.ts` — `PresignUploadInput/Result`, `PresignDownloadInput`, `StorageConfig`.
- `storage.presigner.ts` — `StoragePresigner` interface + `LocalStoragePresigner` (config-driven
  stub matching ADR 0006: `presignUpload → {uploadUrl,key}`, `presignDownload → signedUrl`,
  `buildKey`). Keys/URLs never logged. Registered under the `STORAGE_PRESIGNER` token.

**Module** (`src/app/doctors/`) — `entity/` (DoctorProfile, VerificationDocument), `enums.ts`
(VerificationStatus, DocumentType, DocumentStatus), `dto/` (4 request + 4 response), `repository/`
(doctor-profile, verification-document — explicit `<MODULE>_COLUMNS`, never `SELECT *`),
`service/doctors.service.ts` (owns the apply transaction; unique-violation→409; rules 1-9),
`controller/doctors.controller.ts` (DTOs only; server-side ownership), `errors.ts`, `types.ts`,
`tokens.ts`, `register.ts` (`registerDoctors`), `routes.ts` (`doctorsRoutes`).

**Consumer surface** exposed for US2/US3 on `DoctorsService`:
`getProfileByUserId`, `getByPublicId`, `setVerificationStatus(publicId|id, status, conn?)`,
`listApplications(filter, page, conn?)`.

**Tests** — `tests/unit/doctors/{doctors.service,doctor-profile.repository,storage-presigner}.test.ts`;
`tests/integration/doctors.integration.test.ts` (real DB/Redis; mounts the router directly ahead
of the central reconciler).

**Deferred (see `tasks.md`):** central DI/route wiring (reconciler), zod env for storage TTLs/secrets,
platform rate limiter on apply/upload-url, audit of credential-file access (needs an AuditAction
value), specialty linkage in the apply transaction. These match spec §8 open questions #2/#3 and §6.
