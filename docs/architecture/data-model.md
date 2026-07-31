---
title: Care Service — Data Model
owner: care-team
service: care-service
status: stable
diataxis: reference
last_verified: 2026-07-31
tags: [architecture, data-model, database, reference]
related: [scheduling-and-slots, consultations-lifecycle, medical-records, adr-0011]
---

# Data Model (reference)

Every table Care owns. Conventions (binding — CLAUDE.md §4, §7): PK `id BIGSERIAL`; a public
`public_id UUID` on externally addressable rows; **all timestamps `TIMESTAMPTZ` in UTC**; **money as
`INT` minor units** + `currency VARCHAR(3)`, never `DECIMAL`; enum-likes are `VARCHAR CHECK(... IN
(...))` matching `enums.ts`; every FK is named `fk_<table>_<col>` **and** covered by
`idx_<table>_<col>` (Postgres does not auto-index FKs); **soft-delete** `deleted_at TIMESTAMPTZ NULL`
on profiles + records with partial unique indexes `WHERE deleted_at IS NULL`. Migrations are raw
SQL, append-only; see the `write-migration` skill.

The number one structural fact: **there is no `slots` table.** Availability is derived — see
[scheduling-and-slots.md](./scheduling-and-slots.md).

---

## Doctor domain

### `doctor_profiles`
One per Identity user who is (or is applying to be) a doctor.

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external id |
| `user_id` | `BIGINT NOT NULL` | reference to Identity; **not** an FK (cross-service) |
| `headline` | `VARCHAR(160) NOT NULL` | short professional headline |
| `bio` | `TEXT NULL` | |
| `years_experience` | `INT NOT NULL CHECK (years_experience >= 0)` | |
| `languages` | `TEXT[] NOT NULL` | ISO language codes; searchable |
| `consultation_fee` | `INT NOT NULL CHECK (consultation_fee >= 0)` | **minor units** |
| `currency` | `VARCHAR(3) NOT NULL` | ISO 4217 |
| `default_slot_minutes` | `INT NOT NULL CHECK (default_slot_minutes > 0)` | fallback slice; real duration comes from `consultation_types` |
| `timezone` | `VARCHAR(64) NOT NULL` | IANA tz — the doctor's tz, authoritative for schedule math |
| `verification_status` | `VARCHAR(16) NOT NULL CHECK (verification_status IN ('pending','under_review','verified','rejected','suspended'))` | |
| `is_accepting_patients` | `BOOLEAN NOT NULL` | |
| `created_at` / `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete |

Indexes: `uq_doctor_profiles_user_id` (partial, `WHERE deleted_at IS NULL`) — one active profile per
user; `uq_doctor_profiles_public_id`; `idx_doctor_profiles_verification_status` (partial,
`WHERE deleted_at IS NULL`) — eligibility gate on the search hot path; `idx_doctor_profiles_languages_gin`
(GIN on `languages`) for language filtering. Eligibility for search =
`verification_status = 'verified' AND is_accepting_patients = true AND deleted_at IS NULL`.

**Discovery keyset indexes** (added by `20260728004000_add_discovery_indexes`, all partial on the
eligibility predicate above) make each allow-listed `GET /doctors` sort index-backed:
`idx_doctor_profiles_discovery_created_at` `(created_at, id)` (default),
`idx_doctor_profiles_discovery_consultation_fee` `(consultation_fee, id)` (also serves `minFee`/`maxFee`
range narrowing), `idx_doctor_profiles_discovery_years_experience` `(years_experience, id)`.

**Admin desk indexes** (added by `20260728002020_add_admin_indexes`, both partial `WHERE deleted_at IS NULL`)
serve the `GET /admin/applications` filter-plus-keyset path: `idx_doctor_profiles_status_created_id`
`(verification_status, created_at DESC, id DESC)` (with `?status=`) and `idx_doctor_profiles_created_id`
`(created_at DESC, id DESC)` (unfiltered).

### `verification_documents`
Uploaded credentials awaiting admin review.

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `type` | `VARCHAR(16) NOT NULL CHECK (type IN ('license','id','degree'))` | |
| `file_url` | `TEXT NOT NULL` | storage key; served via **signed expiring URL**, never public |
| `status` | `VARCHAR(16) NOT NULL CHECK (status IN ('pending','approved','rejected'))` | |
| `reviewed_by` | `BIGINT NULL` | Identity user_id of the admin reviewer |
| `review_note` | `TEXT NULL` | |
| `created_at` / `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete — these are sensitive credential files; hard delete never exposed |

FK: `fk_verification_documents_doctor_id` + `idx_verification_documents_doctor_id`. The stored
`file_url` is an object-storage **key**; uploads/downloads use presigned expiring URLs (ADR 0006).

### `specialties`
Global catalog.

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | |
| `name` | `VARCHAR(120) NOT NULL` | |
| `slug` | `VARCHAR(140) NOT NULL` | url-safe |
| `description` | `TEXT NULL` | |
| `created_at` / `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

Indexes: `uq_specialties_slug` (slug uniqueness + `slug → id` resolution for discovery);
`uq_specialties_public_id` (`PATCH /specialties/{id}` resolves by public_id); `idx_specialties_created_at`
(default list order + keyset cursor); `idx_specialties_name` (allow-listed `sortBy=name` browse).

### `doctor_specialties`
Join: which specialties a doctor holds.

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `specialty_id` | `BIGINT NOT NULL` | FK → `specialties(id)` |
| `is_primary` | `BOOLEAN NOT NULL` | at most one primary per doctor — **DB-enforced** (partial unique index) |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

Indexes: `uq_doctor_specialties_doctor_id_specialty_id`; `idx_doctor_specialties_specialty_id`
(supports "doctors in specialty X" on the search hot path); `idx_doctor_specialties_doctor_id`;
`uq_doctor_specialties_one_primary` — **partial unique** `(doctor_id) WHERE is_primary` so the
"one primary specialty per doctor" rule is a DB invariant, not an app check (consistent with the
non-overlap philosophy).

---

## Schedule domain (inputs to availability — never slots)

### `working_hours`
Recurring weekly availability, in the doctor's timezone.

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external id (`WorkingHour.id` is surfaced as this) |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `weekday` | `SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6)` | 0 = Sunday |
| `start_time` | `TIME NOT NULL` | wall-clock in doctor's tz |
| `end_time` | `TIME NOT NULL CHECK (end_time > start_time)` | |
| `created_at` / `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

FK: `fk_working_hours_doctor_id` + `idx_working_hours_doctor_id_weekday` (composite, supports
"this doctor's hours for weekday N"). `uq_working_hours_public_id` — external-id uniqueness.

### `schedule_exceptions`
Overrides for specific dates (days off or custom hours).

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external id (`DELETE /exceptions/{id}` resolves by this) |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `date` | `DATE NOT NULL` | in the doctor's tz |
| `type` | `VARCHAR(16) NOT NULL CHECK (type IN ('day_off','custom_hours'))` | |
| `start_time` | `TIME NULL` | required when `custom_hours` |
| `end_time` | `TIME NULL CHECK (end_time IS NULL OR end_time > start_time)` | |
| `reason` | `VARCHAR(200) NULL` | |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

FK: `fk_schedule_exceptions_doctor_id` + `idx_schedule_exceptions_doctor_id_date` (composite,
supports the availability window read for a date range). `uq_schedule_exceptions_public_id` —
external-id uniqueness.

Table CHECK `chk_schedule_exceptions_shape` makes the `type` self-consistent (a `custom_hours` row
must carry both times **and** be time-ordered; a `day_off` row must carry neither) — the column-level
CHECK alone cannot:
```sql
CHECK ( (type = 'custom_hours' AND start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time)
     OR (type = 'day_off'      AND start_time IS NULL     AND end_time IS NULL) )
```

### `consultation_types`
Named offerings; **duration and price live here, not globally.**

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `name` | `VARCHAR(120) NOT NULL` | |
| `duration_minutes` | `INT NOT NULL CHECK (duration_minutes > 0)` | the slice size for slot computation |
| `price` | `INT NOT NULL CHECK (price >= 0)` | **minor units** (currency from the profile) |
| `created_at` / `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete — retires a type without breaking `consultations.type_id` (Phase-1 exposes no DELETE, so nothing sets it yet) |

FK: `fk_consultation_types_doctor_id` + `idx_consultation_types_doctor_id` (**partial**,
`WHERE deleted_at IS NULL` — retired types drop out of the owner-list / booking hot path);
`uq_consultation_types_public_id` — external-id uniqueness.

---

## Consultation & patient domain

### `patient_profiles`
One per Identity user acting as a patient.

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | |
| `user_id` | `BIGINT NOT NULL` | reference to Identity; not an FK |
| `date_of_birth` | `DATE NULL` | |
| `gender` | `VARCHAR(20) NULL` | |
| `blood_type` | `VARCHAR(3) NULL` | |
| `allergies` | `TEXT NULL` | |
| `chronic_conditions` | `TEXT NULL` | |
| `timezone` | `VARCHAR(64) NOT NULL` | IANA tz — used to render slots to the patient |
| `created_at` / `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete |

Index: `uq_patient_profiles_user_id` (partial, `WHERE deleted_at IS NULL`).

### `consultations`
The booking. **This table carries the overlap invariant.**

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `patient_id` | `BIGINT NOT NULL` | FK → `patient_profiles(id)` |
| `type_id` | `BIGINT NOT NULL` | FK → `consultation_types(id)` |
| `starts_at` | `TIMESTAMPTZ NOT NULL` | UTC; future-only at insert |
| `ends_at` | `TIMESTAMPTZ NOT NULL CHECK (ends_at > starts_at)` | derived from the duration snapshot |
| `duration_minutes` | `INT NOT NULL CHECK (duration_minutes > 0)` | **snapshot** of the type's duration at booking (gives `ends_at` provenance) — ADR 0005 |
| `price_amount` | `INT NOT NULL CHECK (price_amount >= 0)` | **snapshot** of the type's price at booking, **minor units** — ADR 0005 |
| `currency` | `VARCHAR(3) NOT NULL` | **snapshot** of the doctor's currency at booking — ADR 0005 |
| `status` | `VARCHAR(16) NOT NULL CHECK (status IN ('booked','waiting','in_progress','completed','cancelled','no_show'))` | |
| `complaint_text` | `TEXT NULL` | patient's chief complaint at booking |
| `patient_timezone` | `VARCHAR(64) NOT NULL` | snapshot of the patient's tz at booking |
| `meeting_url` | `TEXT NULL` | **doctor-supplied** video meeting link (Care integrates no video provider); set by the assigned doctor, surfaced on `join` within the session window — ADR 0009 |
| `joined_at` | `TIMESTAMPTZ NULL` | |
| `cancel_reason` | `VARCHAR(200) NULL` | |
| `cancelled_by` | `BIGINT NULL` | Identity user_id who cancelled |
| `created_at` / `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

FKs: `fk_consultations_doctor_id` (+ `idx_consultations_doctor_id_starts_at`, covering),
`fk_consultations_patient_id` (+ `idx_consultations_patient_id`),
`fk_consultations_type_id` (+ `idx_consultations_type_id`).
`uq_consultations_public_id` — external-id uniqueness (`GET /consultations/{id}` + every PATCH by public id).
Query indexes: `idx_consultations_doctor_id_starts_at` `(doctor_id, starts_at)` (equality then range) —
the availability read ("this doctor's active bookings in `[from, to)`"), the `/calendar` date-range, and
the `/waiting-room` filter; `idx_consultations_doctor_id_patient_id` `(doctor_id, patient_id)` — the
care-relationship probe (`ConsultationRelationshipPort.hasRelationship`: does this doctor have a
consultation with this patient) backing patient-record cross-owner access checks.

**Overlap exclusion constraint (the core safety invariant).** Requires the `btree_gist` extension:

```sql
-- no two ACTIVE consultations for one doctor may overlap in time
ALTER TABLE consultations
  ADD CONSTRAINT excl_consultations_no_overlap
  EXCLUDE USING gist (
    doctor_id WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  )
  WHERE (status IN ('booked','waiting','in_progress'));
```

The `WHERE` clause scopes the constraint to **active** states so a `cancelled`/`no_show`/`completed`
consultation never blocks a new booking in the same window. A concurrent double-book raises a
`23P01` exclusion-violation, which the booking service maps to a `409 SlotUnavailable` — the app is
never the arbiter of non-overlap. See [scheduling-and-slots.md](./scheduling-and-slots.md).

---

## Clinical domain

### `medical_records`
One per **completed** consultation; append-only after 24h (amendments only).

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | |
| `consultation_id` | `BIGINT NOT NULL` | FK → `consultations(id)`; the consultation must be `completed` |
| `patient_id` | `BIGINT NOT NULL` | FK → `patient_profiles(id)` |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)`; the **assigned** doctor |
| `chief_complaint` | `TEXT NULL` | clinical |
| `examination_notes` | `TEXT NULL` | clinical — **never** in logs, **never** to admins |
| `diagnosis_text` | `TEXT NULL` | clinical |
| `diagnosis_code` | `VARCHAR(16) NULL` | ICD-10 code |
| `treatment_plan` | `TEXT NULL` | clinical |
| `follow_up_in_days` | `INT NULL CHECK (follow_up_in_days IS NULL OR follow_up_in_days >= 0)` | |
| `is_amended` | `BOOLEAN NOT NULL DEFAULT false` | set true once an amendment exists (cheap read; source of truth is the amendments table) |
| `created_at` / `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete |

Indexes: `uq_medical_records_consultation_id` (partial, `WHERE deleted_at IS NULL`) — one record per
consultation; `idx_medical_records_patient_id` (patient reading own history);
`idx_medical_records_doctor_id`. Edits **< 24h** happen in place; **≥ 24h** clinical fields freeze and
a correction is a new `medical_record_amendments` row (below), never an in-place overwrite — ADR 0004
and [medical-records.md](./medical-records.md).

### `medical_record_amendments`
Append-only corrections to a frozen record (ADR 0004). The base `medical_records` row stays authoritative;
each amendment is an immutable, attributed change that preserves prior clinical text.

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | |
| `record_id` | `BIGINT NOT NULL` | FK → `medical_records(id)` |
| `amended_by` | `BIGINT NOT NULL` | Identity user_id of the **assigned** doctor |
| `amendment_reason` | `VARCHAR(500) NOT NULL` | why the correction was made (required) |
| `chief_complaint` / `examination_notes` / `diagnosis_text` / `treatment_plan` | `TEXT NULL` | snapshot of the changed clinical fields (only what changed) |
| `diagnosis_code` | `VARCHAR(16) NULL` | ICD-10, if changed |
| `follow_up_in_days` | `INT NULL CHECK (follow_up_in_days IS NULL OR follow_up_in_days >= 0)` | if changed |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

FK: `fk_medical_record_amendments_record_id` + `idx_medical_record_amendments_record_id`
(composite `(record_id, created_at)` — amendment history newest-first). Append-only: no `updated_at`,
no soft-delete. Every amendment is audited to `audit_logs`.

### `record_attachments`

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | |
| `record_id` | `BIGINT NOT NULL` | FK → `medical_records(id)` |
| `file_url` | `TEXT NOT NULL` | object-storage **key**; upload/download via presigned expiring URL (ADR 0006) |
| `file_type` | `VARCHAR(60) NOT NULL` | MIME type |
| `description` | `VARCHAR(200) NULL` | |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete — sensitive clinical files; hard delete never exposed |

FK: `fk_record_attachments_record_id` + `idx_record_attachments_record_id`.

---

## Content & audit

### `help_articles`

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | |
| `title` | `VARCHAR(200) NOT NULL` | |
| `body` | `TEXT NOT NULL` | |
| `category` | `VARCHAR(80) NOT NULL` | |
| `audience` | `VARCHAR(16) NOT NULL CHECK (audience IN ('patient','doctor'))` | |
| `is_published` | `BOOLEAN NOT NULL` | unpublished visible to admins/authors only |
| `created_at` / `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |
| `deleted_at` | `TIMESTAMPTZ NULL` | soft-delete — `DELETE` sets it; the row is dropped from every read path (no hard delete exposed) |

Indexes: `uq_help_articles_public_id` (partial, `WHERE deleted_at IS NULL` — a soft-deleted id never
blocks a new one); `idx_help_articles_audience_category` `(audience, category)`, `idx_help_articles_created_at`
(default order + keyset cursor), and `idx_help_articles_title` (`sortBy=title` browse) — **all three
partial** `WHERE is_published = true AND deleted_at IS NULL`, scoped to the published/live set the public
list can ever see.

### `audit_logs`
Append-only. Every clinical-record access and every privileged action lands here.

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `actor_user_id` | `BIGINT NOT NULL` | Identity user_id of the actor |
| `action` | `VARCHAR(80) NOT NULL` | e.g. `record.read`, `record.amend`, `doctor.suspend` |
| `entity_type` | `VARCHAR(60) NOT NULL` | e.g. `medical_record`, `consultation` |
| `entity_id` | `BIGINT NULL` | |
| `metadata` | `JSONB NOT NULL DEFAULT '{}'::jsonb` | **no clinical content / PII** — ids and context only |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

Indexes: `idx_audit_logs_entity_type_entity_id` `(entity_type, entity_id)` (audit trail for a resource);
`idx_audit_logs_actor_user_id` (everything one actor did); `idx_audit_logs_created_at` `(created_at DESC)`
(time-ordered admin read + default `created_at DESC, id DESC` keyset cursor).

---

## AI domain (Phase 2a)

### `ai_inferences`
The AI **spend-and-outcome** record — **not** a clinical record. Every parse attempt that reaches the
provider (or its content-hash cache) writes exactly one row: `succeeded`, `failed`, or `refused`, with
the provider's real token counts (a spend log of successes only would hide real cost). Pre-provider
rejections (kill switch, admission control, budget, breaker) write **no** row.

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `public_id` | `UUID NOT NULL DEFAULT gen_random_uuid()` | external id — the only id that leaves the service |
| `kind` | `VARCHAR(40) NOT NULL` | `CHECK (kind IN ('complaint_parse'))` — extensible by an append-only CHECK change |
| `requested_by_user_id` | `BIGINT NOT NULL` | reference to Identity; **not** an FK (this table has none) |
| `input_sha256` | `CHAR(64) NOT NULL` | SHA-256 of the **normalized** complaint, `CHECK (~ '^[0-9a-f]{64}$')`. **The complaint text is never stored** (ADR 0011) |
| `input_chars` | `INT NOT NULL CHECK (> 0)` | code-point length of the normalized input |
| `status` | `VARCHAR(20) NOT NULL` | `CHECK (status IN ('succeeded','failed','refused'))` |
| `output` | `JSONB NULL` | the validated, allow-listed result only — scalars plus ≤10 bounded symptom labels |
| `error_code` | `VARCHAR(60) NULL` | the stable error code on a non-success |
| `red_flag` | `BOOLEAN NOT NULL` | **no default** — a safety column the writer sets explicitly on every path |
| `model` | `VARCHAR(60) NOT NULL` | the model the provider **actually served**, not the configured name |
| `prompt_version` | `VARCHAR(20) NOT NULL` | so an output stays attributable to an exact prompt |
| `input_tokens` / `output_tokens` | `INT NOT NULL CHECK (>= 0)` | durable actual spend; `0` on a cache hit or a pre-provider failure |
| `latency_ms` | `INT NOT NULL CHECK (>= 0)` | |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | server-authoritative; the retention scan key |

Two **biconditional** CHECKs make an incoherent row unrepresentable:
`(status = 'succeeded') = (output IS NOT NULL)` and `(status = 'succeeded') = (error_code IS NULL)`.

Indexes: `uq_ai_inferences_public_id` (external addressing);
`idx_ai_inferences_requested_by_user_id_created_at` `(requested_by_user_id, created_at DESC, id DESC)`
— the only list path, the own-history keyset read, with `id` in the index so the tie-break is
index-ordered (`requested_by_user_id` deliberately has no standalone index);
`idx_ai_inferences_created_at` (the retention purge scan + day-bounded spend rollups);
`idx_ai_inferences_input_sha256` (duplicate-content spend forensics — **not** unique: the same
fingerprint legitimately recurs across users and days).

**No `updated_at`, no `deleted_at`, no FKs.** The row is append-only, and retention requires a **real**
delete — a soft delete would keep the fingerprint forever and defeat the 30-day window. This is a
deliberate, documented exception to the soft-delete rule, which applies to profiles and records
(ADR 0011); `npm run purge:ai` hard-deletes past `AI_RETENTION_DAYS`.

> The keyset cursor for this table is built from `to_char(created_at AT TIME ZONE 'UTC', …'.US"Z"')`
> — **microsecond** text taken from SQL, not from the entity's JS `Date` (which is
> millisecond-only and silently dropped rows inside the same millisecond). See `ai/tasks.md`
> deviation 12; the same pattern in the Phase-1 repositories is tracked as issue #22.

---

## Cross-cutting rules recap
- **UTC everywhere.** Wall-clock schedule inputs (`working_hours`, `schedule_exceptions`) are `TIME`
  interpreted in the doctor's `timezone`; all instants (`consultations.starts_at`, all
  `*_at`) are `TIMESTAMPTZ` UTC.
- **Money is `INT` minor units** (`consultation_fee`, `price`) with a `currency` on the profile.
- **Soft-delete** on profiles, records, and the two sensitive-file tables (`verification_documents`,
  `record_attachments`); hard delete is never exposed. Uniqueness on soft-deletable rows is a partial
  unique index `WHERE deleted_at IS NULL`.
- **DB invariants, not app checks:** non-overlap (`excl_consultations_no_overlap`), one-primary-specialty
  (`uq_doctor_specialties_one_primary`), and `schedule_exceptions` shape (`chk_schedule_exceptions_shape`).
- **Money is snapshotted at booking** onto `consultations` (`price_amount`, `currency`, `duration_minutes`)
  so a later `consultation_types` edit never rewrites a past booking's terms (ADR 0005).
- **Files live in object storage**, not Postgres — the DB holds keys; access is via presigned expiring
  URLs (ADR 0006).
- No `SELECT *`; every list is cursor-paginated and every filter is index-backed (CLAUDE.md §17).
