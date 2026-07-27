---
title: Care Service — Data Model
owner: care-team
service: care-service
status: stable
diataxis: reference
last_verified: 2026-07-23
tags: [architecture, data-model, database, reference]
related: [scheduling-and-slots, consultations-lifecycle, medical-records]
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
user; `idx_doctor_profiles_public_id`; `idx_doctor_profiles_verification_status` — eligibility filter
on the search hot path; a GIN index on `languages` for language filtering. Eligibility for search =
`verification_status = 'verified' AND is_accepting_patients = true AND deleted_at IS NULL`.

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

Index: `uq_specialties_slug`.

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
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `weekday` | `SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 6)` | 0 = Sunday |
| `start_time` | `TIME NOT NULL` | wall-clock in doctor's tz |
| `end_time` | `TIME NOT NULL CHECK (end_time > start_time)` | |
| `created_at` / `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

FK: `fk_working_hours_doctor_id` + `idx_working_hours_doctor_id_weekday` (composite, supports
"this doctor's hours for weekday N").

### `schedule_exceptions`
Overrides for specific dates (days off or custom hours).

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL` PK | |
| `doctor_id` | `BIGINT NOT NULL` | FK → `doctor_profiles(id)` |
| `date` | `DATE NOT NULL` | in the doctor's tz |
| `type` | `VARCHAR(16) NOT NULL CHECK (type IN ('day_off','custom_hours'))` | |
| `start_time` | `TIME NULL` | required when `custom_hours` |
| `end_time` | `TIME NULL CHECK (end_time IS NULL OR end_time > start_time)` | |
| `reason` | `VARCHAR(200) NULL` | |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

FK: `fk_schedule_exceptions_doctor_id` + `idx_schedule_exceptions_doctor_id_date` (composite,
supports the availability window read for a date range).

Table CHECK `chk_schedule_exceptions_shape` makes the `type` self-consistent (a `custom_hours` row
must carry both times; a `day_off` row must carry neither) — the column-level CHECK alone cannot:
```sql
CHECK ( (type = 'custom_hours' AND start_time IS NOT NULL AND end_time IS NOT NULL)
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

FK: `fk_consultation_types_doctor_id` + `idx_consultation_types_doctor_id`.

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

FKs: `fk_consultations_doctor_id` (+ `idx_consultations_doctor_id`),
`fk_consultations_patient_id` (+ `idx_consultations_patient_id`),
`fk_consultations_type_id` (+ `idx_consultations_type_id`).
Query index: `idx_consultations_doctor_id_starts_at` (equality then range) — the availability read
("this doctor's bookings in `[from, to)`") and the doctor calendar.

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

Indexes: `idx_help_articles_public_id`; `idx_help_articles_audience_category` (public list filter,
scoped to `is_published = true`).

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

Indexes: `idx_audit_logs_entity_type_entity_id` (audit trail for a resource);
`idx_audit_logs_actor_user_id`; `idx_audit_logs_created_at` (time-ordered admin read).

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
