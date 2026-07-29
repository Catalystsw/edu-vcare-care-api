---
title: Specialties — Spec
owner: care-team
service: care-service
module: specialties
status: approved
diataxis: reference
last_verified: 2026-07-28
tags: [module, specialties, spec, catalog]
related: [brainstorm, data-model, api, phase-1, doctors]
---

# Specialties — Spec

**Version:** 1.0 · **Status: Ready for Implementation**

The specialty **catalog** and the `doctor_specialties` join that binds a doctor to the specialties they
practice. Contracts are the source of truth: this spec mirrors `contracts/openapi.yaml` (tag
`specialties`) and `docs/architecture/data-model.md`; the contract wins on any conflict (conflicts are
flagged in **Open questions**).

---

## 1. Overview

- **Owns:** the `specialties` table (global, admin-curated catalog) and the `doctor_specialties` join
  table (schema + DB invariants). The specialties module owns catalog CRUD; the **doctors** module owns
  the *write path* into `doctor_specialties` (assigning specialties during apply / profile edit) — this
  module supplies the join's migration and read helpers only.
- **Key principles:**
  - Catalog is a small, mostly-read, global reference table — **no soft-delete, no `is_active`** (neither
    the contract's `Specialty` schema nor the data-model carries them; catalog rows are created and
    edited, not lifecycled).
  - `slug` is the stable public handle used by discovery (`GET /doctors?specialty=<slug>`), **unique**
    and **immutable** after creation (the contract's `SpecialtyUpdate` intentionally omits `slug`).
  - External addressing by `public_id` **UUID** (PRD decision #8); the numeric `id` is internal only.
  - "One primary specialty per doctor" is a **DB invariant** (partial unique index), never an app check —
    consistent with the platform's DB-invariant philosophy (overlap, exception shape).
- **Dependencies:**
  - `doctor_profiles` (doctors module) — FK target of `doctor_specialties.doctor_id`; its migration must
    run **before** the `doctor_specialties` migration.
  - `lib/auth` — `authenticate` + `restrictTo('admin')` for writes; public read is unauthenticated.
  - `lib/http/pagination` — cursor pagination; `lib/idempotency` — write idempotency; `lib/validation` —
    `validateBody`. No cross-service (Identity) calls in this module.

---

## 2. Database schema

Conventions (binding — CLAUDE.md §4, §7; `write-migration` skill): PK `id BIGSERIAL`; `public_id UUID`
on externally addressable rows; `TIMESTAMPTZ` UTC; every FK named `fk_<table>_<col>` + covering
`idx_<table>_<col>`; no defaults on critical columns; each index commented with its query path.

### 2.1 `specialties` (migration `<ts>_create_specialties.ts`)

| Column | Type | Constraints |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `public_id` | `UUID` | `NOT NULL DEFAULT gen_random_uuid()` (external id) |
| `name` | `VARCHAR(120)` | `NOT NULL` |
| `slug` | `VARCHAR(140)` | `NOT NULL` (url-safe, immutable after create) |
| `description` | `TEXT` | `NULL` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` (app sets on `PATCH`) |

Indexes (each names its query path):

| Index | Definition | Query path |
|---|---|---|
| `uq_specialties_slug` | `UNIQUE (slug)` | enforces slug uniqueness **and** resolves `slug → id` for discovery `GET /doctors?specialty=<slug>` |
| `uq_specialties_public_id` | `UNIQUE (public_id)` | external addressing — `PATCH /specialties/{id}` lookup by `public_id` (decision #8) |
| `idx_specialties_created_at` | `(created_at)` | default list ordering `GET /specialties?sortBy=created_at` + cursor pagination |
| `idx_specialties_name` | `(name)` | `GET /specialties?sortBy=name` (alphabetical catalog) |

Notes: cursor pagination tie-breaks the sort key with the PK `id` (already indexed) for a total order.
`uq_specialties_public_id` and the two sort indexes extend the data-model summary (which lists only
`uq_specialties_slug`); they are required by decision #8 addressing and decision #6 index-backed sorts.

### 2.2 `doctor_specialties` (migration `<ts>_create_doctor_specialties.ts`)

Ordering: this migration must be timestamped **after** both `create_specialties` and the doctors
module's `create_doctor_profiles` (both FK targets must exist).

| Column | Type | Constraints |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `doctor_id` | `BIGINT` | `NOT NULL`, FK → `doctor_profiles(id)` |
| `specialty_id` | `BIGINT` | `NOT NULL`, FK → `specialties(id)` |
| `is_primary` | `BOOLEAN` | `NOT NULL` (no default — the writer sets it explicitly) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |

Constraints & indexes:

| Name | Definition | Purpose |
|---|---|---|
| `fk_doctor_specialties_doctor_id` | `FK (doctor_id) → doctor_profiles(id)` | referential integrity |
| `fk_doctor_specialties_specialty_id` | `FK (specialty_id) → specialties(id)` | referential integrity |
| `uq_doctor_specialties_doctor_id_specialty_id` | `UNIQUE (doctor_id, specialty_id)` | a doctor holds a specialty at most once; leading `doctor_id` also covers the doctor FK |
| `uq_doctor_specialties_one_primary` | `UNIQUE (doctor_id) WHERE is_primary` | **DB invariant**: at most one primary specialty per doctor |
| `idx_doctor_specialties_specialty_id` | `(specialty_id)` | **search hot path** — "doctors in specialty X"; covers the specialty FK |
| `idx_doctor_specialties_doctor_id` | `(doctor_id)` | "specialties for a doctor" (per data-model) — note this is largely redundant with the composite unique's leading column; kept to mirror the data-model, safe to drop as an optimization |

The join has **no `public_id`** (internal, never externally addressed) and **no soft-delete** (membership
is added/removed outright by the doctors module).

---

## 3. API contract

Base path `/` (mounted under `/api`). Global default security is `cookieAuth` (user JWT); list is
explicitly public (`security: []`). All lists are cursor-paginated; all state-changing routes carry the
Redis idempotency middleware. DTOs are `class-validator`-decorated and validated via
`validateBody(Dto, req.body)`; responses are DTOs built with `.from(entity)` (never entities).

### 3.1 `GET /specialties` — list the catalog (public)

- **Auth:** none (`security: []`).
- **Query:** `cursor?`, `limit?` (default 20, max 100), `sortBy?` (default `created_at`), `sortOrder?`
  (`asc|desc`, default `desc`). `sortBy` is validated against the **allow-list** (§4); an unlisted value
  → `400 ValidationError`.
- **Response 200** — `SpecialtyListResponse`: `{ success:true, data: Specialty[], meta: PageMeta }`.
  `Specialty = { id (public_id UUID), name, slug, description|null, createdAt }`.
- **Meta:** `{ nextCursor|null, hasMore, count }` (fetch `limit + 1` to compute `hasMore`).
- **Status:** `200`.

### 3.2 `POST /specialties` — create a specialty (admin)

- **Auth:** `authenticate` + `restrictTo('admin')`.
- **Idempotency:** `idempotency()` (non-strict) — an `Idempotency-Key` header is honored when present
  (24h replay), not required (mirrors the contract's optional `IdempotencyKey` parameter).
- **Request DTO** `SpecialtyCreateDto`:

  | Field | Rules |
  |---|---|
  | `name` | `@IsString` `@IsNotEmpty` `@MaxLength(120)` |
  | `slug` | `@IsString` `@IsNotEmpty` `@MaxLength(140)` `@Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)` (lowercase url-safe) |
  | `description` | `@IsOptional` `@IsString` (nullable) |

- **Response 201** — `SpecialtyResponse`: `{ success:true, data: Specialty }`.
- **Status / errors:** `201`; `400 ValidationError`; `401 Unauthorized`; `403 Forbidden`;
  `409 SpecialtySlugTaken` (duplicate slug — DB `uq_specialties_slug` `23505` mapped by the service).

### 3.3 `PATCH /specialties/{id}` — update a specialty (admin)

- **Auth:** `authenticate` + `restrictTo('admin')`. Path `id` is the **`public_id` UUID** (decision #8).
- **Idempotency:** `idempotency()` (non-strict) wired per CLAUDE.md §10 (all writes). *Note:* the
  contract does not list an `Idempotency-Key` parameter on this operation — see **Open questions**.
- **Request DTO** `SpecialtyUpdateDto` (partial; `slug` intentionally **not** updatable):

  | Field | Rules |
  |---|---|
  | `name` | `@IsOptional` `@IsString` `@IsNotEmpty` `@MaxLength(120)` |
  | `description` | `@IsOptional` `@IsString` (nullable) |

- **Response 200** — `SpecialtyResponse`.
- **Status / errors:** `200`; `400 ValidationError` (bad body or non-UUID `id`); `401 Unauthorized`;
  `403 Forbidden`; `404 SpecialtyNotFound`.

---

## 4. Business rules (unit-test each)

1. **Slug is unique** — enforced by `uq_specialties_slug`. The service catches Postgres `23505` on that
   constraint and throws `SpecialtySlugTakenError` (409); it may pre-check via `findBySlug` for a friendly
   message, but the DB is the arbiter (a concurrent insert race still yields exactly one winner → 409).
2. **Slug is immutable** — `PATCH` only touches `name` / `description`; `slug` is never read from the
   update body (the DTO has no `slug` field).
3. **One primary specialty per doctor** — guaranteed by `uq_doctor_specialties_one_primary`
   (`WHERE is_primary`); a second primary insert/update raises `23505`, surfaced by the doctors module as
   a conflict. (Read-path invariant asserted here; write path lives in doctors.)
4. **Admin-only writes** — `POST` and `PATCH` require `role === 'admin'` from the verified JWT
   (`restrictTo('admin')`); role is never taken from client input.
5. **Public read** — `GET /specialties` requires no authentication and returns the full catalog,
   cursor-paginated.
6. **`sortBy` allow-list** (decision #6) — the only accepted sort columns are **`created_at`** and
   **`name`** (both index-backed); any other value is rejected `400` before the query runs
   (injection-safe: the column is chosen from a server-side whitelist, never interpolated from input).
7. **External addressing** — `PATCH` resolves the row by `public_id`; a syntactically invalid UUID →
   `400`, a well-formed-but-absent UUID → `404 SpecialtyNotFound`. The numeric `id` is never accepted
   from clients.
8. **`updated_at` bumped on edit** — the service sets `updated_at = now()` within the update; catalog
   writes are single-row and need no transaction (no multi-table write in this module).

---

## 5. Error codes

Stable `AppError` instances (`app/specialties/errors.ts`), matching the shared envelope
`{ success:false, error:{ code, message, correlationId } }` (§16).

| ErrorName (`code`) | HTTP | When |
|---|---|---|
| `SpecialtyNotFound` | 404 | `PATCH` target `public_id` does not exist |
| `SpecialtySlugTaken` | 409 | create with a `slug` already in the catalog (`uq_specialties_slug` / `23505`) |
| `ValidationError` | 400 | shared — `validateBody` failure, non-UUID path id, or `sortBy` not in allow-list |
| `Unauthorized` | 401 | shared — missing/invalid user JWT on a write |
| `Forbidden` | 403 | shared — authenticated non-admin on a write |

Module instances:
```
export const SpecialtyNotFoundError = new AppError("SpecialtyNotFound", 404);
export const SpecialtySlugTakenError = new AppError("SpecialtySlugTaken", 409);
```

---

## 6. Security

- **AuthN:** user JWT validated locally against Identity's shared public key (`authenticate`); no
  per-request network call. `GET /specialties` is intentionally unauthenticated (public catalog).
- **AuthZ:** deny-by-default. Writes require `restrictTo('admin')`; the `admin` capability is the JWT
  `role` claim (PRD decision #1), resolved from the verified token, never from client input / `X-User-Id`.
  No ownership dimension (catalog is global).
- **Idempotency:** `POST` (and `PATCH`, per §10) run the Redis idempotency middleware (non-strict); a
  replayed `Idempotency-Key` returns the cached response for 24h.
- **Input safety:** `slug` restricted to a url-safe pattern; `sortBy` chosen from a server-side allow-list
  (no dynamic SQL identifiers); no `SELECT *`.
- **Rate limiting:** the public `GET /specialties` inherits the platform's public-read rate limit
  (shared with discovery search, §15); the catalog is cache-friendly (small, mostly static).
- **Logging:** structured JSON with `correlationId`; no secrets. No clinical data or PII exists in this
  module.

---

## 7. Out of scope

- Doctor↔specialty **assignment** writes (assigning/primary-flagging) — owned by the **doctors** module;
  this spec supplies only the `doctor_specialties` schema + read helpers and the one-primary invariant.
- Deleting / deactivating specialties (`DELETE`, `is_active`) — not in the contract; catalog rows are
  created and edited only. Any future retirement needs a contract + data-model change (an ADR).
- Discovery search itself (`GET /doctors?specialty=`) — owned by the **doctors** module; this module only
  guarantees the `slug → id` and `specialty_id → doctors` index paths it depends on.
- Everything in CLAUDE.md §19 (auth/account state, payments, clinical, video, notifications).

---

## 8. Open questions

1. **`PATCH /specialties/{id}` idempotency parameter** — CLAUDE.md §10 wires the idempotency middleware
   on *all* writes, but the contract's `PATCH` operation lists no `Idempotency-Key` parameter (only
   `POST` does). Resolution taken here: apply `idempotency()` non-strict on both, treating the header as
   optional; if the contract should advertise the parameter on `PATCH`, add it there (contract wins).
2. **Standalone `idx_doctor_specialties_doctor_id`** — redundant with the leading column of
   `uq_doctor_specialties_doctor_id_specialty_id`. Kept to mirror the data-model; confirm whether to drop
   it (minor write-amplification saving) in a data-model pass. Not blocking.

---

## 9. Files the developer creates (module skeleton, §5)

```
src/app/specialties/
  entity/specialty.entity.ts               # plain class, Partial ctor, no decorators
  dto/specialty-create.dto.ts              # SpecialtyCreateDto (class-validator)
  dto/specialty-update.dto.ts              # SpecialtyUpdateDto (partial; no slug)
  dto/specialty-response.dto.ts            # static from(entity) → { id, name, slug, description, createdAt }
  repository/specialty.repository.ts       # SPECIALTY_COLUMNS + toEntity; insert/findByPublicId/findBySlug/updateByPublicId/list (conn?: Knex = db); no SELECT *
  service/specialty.service.ts             # @injectable(); create/update/list; maps 23505→SpecialtySlugTaken; registered in container
  controller/specialty.controller.ts       # @injectable(); arrow methods; validate→service→DTO→sendSuccess/sendPaginated; catch→next
  routes.ts                                # GET (public) · POST (admin+idempotency) · PATCH (admin+idempotency)
  errors.ts                                # SpecialtyNotFoundError, SpecialtySlugTakenError
  types.ts                                 # SpecialtyRow, SpecialtyListQuery, SPECIALTY_SORTABLE allow-list const
  # enums.ts — not needed (no CHECK-backed enum columns in this module)

src/migrations/
  <ts>_create_specialties.ts               # raw SQL: table + uq_specialties_slug/uq_specialties_public_id/idx_created_at/idx_name
  <ts>_create_doctor_specialties.ts        # raw SQL: table + FKs + uq (doctor_id,specialty_id) + partial-unique one-primary + idx_specialty_id/idx_doctor_id  (sequenced AFTER doctor_profiles)
```
Then mount the router in `src/routes.ts`. Tests: `tests/unit/specialties/*` (rules 1-8) and
`tests/integration/specialties.integration.test.ts` (public list, admin create → duplicate-slug 409,
admin patch, non-admin 403, unlisted `sortBy` 400).

---

## As-built

_Empty — populated after implementation (`/develop` → `/update-docs`)._
