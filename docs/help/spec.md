---
title: Help — Spec
owner: care-team
service: care-service
module: help
status: approved
diataxis: reference
last_verified: 2026-07-28
tags: [module, help, spec, content]
related: [brainstorm, data-model, api, phase-1]
---

# Help — Spec

**Version:** 1.0 · **Status: Ready for Implementation** (with non-blocking Open questions, §8)

The **help content** module (US5): an admin-curated library of `help_articles` segmented by `audience`
(`patient` | `doctor`) and `category`. Public read exposes **only published** articles; admins own the
full lifecycle (create, edit, publish/unpublish, soft-delete). An **independent** module — no FKs, no
cross-service Identity calls, no clinical data. Contracts are the source of truth: this spec mirrors
`contracts/openapi.yaml` (tag `help`) and `docs/architecture/data-model.md`; **the contract wins** on any
conflict (conflicts are flagged in **Open questions**, §8).

---

## 1. Overview

- **Owns:** the `help_articles` table (schema, DB invariants) and the `/help-articles` HTTP surface
  (public read + admin CRUD).
- **Key principles:**
  - **Public sees only published.** The public list and detail endpoints filter to
    `is_published = true AND deleted_at IS NULL`. An unpublished or soft-deleted article is invisible to
    the public surface (`404` on detail).
  - **Admin-only writes.** Create / update / delete require the `admin` JWT `role` claim
    (`restrictTo('admin')`, PRD decision #1) — deny-by-default, role never taken from client input.
  - **Soft-delete only** (CLAUDE.md §13 rule 22 — "hard delete never exposed"). `DELETE` sets
    `deleted_at`; the row is retained, dropped from every read path via partial indexes.
  - **External addressing by `public_id` UUID** (decision #8); the numeric `id` is internal only.
  - **`sortBy` allow-list** (decision #6) — sort columns chosen from a server-side, index-backed
    whitelist; any other value is rejected `400` (injection-safe, no dynamic SQL identifiers).
  - No clinical data / PII — this is public marketing/FAQ content; no `AuditLog` writes required.
- **Dependencies:**
  - `lib/auth` — `authenticate` + `restrictTo('admin')` for writes; public reads are unauthenticated.
  - `lib/http/pagination` (cursor), `lib/idempotency` (write idempotency), `lib/validation`
    (`validateBody`). **No** `doctor_profiles`/other-module FK dependency → this module can ship
    independently, in any order.

---

## 2. Database schema

Conventions (binding — CLAUDE.md §4, §7; `write-migration` skill): PK `id BIGSERIAL`; `public_id UUID` on
externally addressable rows; enum-likes are `VARCHAR CHECK (col IN (...))` matching `enums.ts`;
`TIMESTAMPTZ` UTC; no defaults on critical columns; soft-delete via `deleted_at` with partial indexes
`WHERE deleted_at IS NULL`; each index commented with the query path it serves.

### 2.1 `help_articles` (migration `<ts>_create_help_articles.ts`)

| Column | Type | Constraints |
|---|---|---|
| `id` | `BIGSERIAL` | PK |
| `public_id` | `UUID` | `NOT NULL DEFAULT gen_random_uuid()` (external id) |
| `title` | `VARCHAR(200)` | `NOT NULL` |
| `body` | `TEXT` | `NOT NULL` |
| `category` | `VARCHAR(80)` | `NOT NULL` |
| `audience` | `VARCHAR(16)` | `NOT NULL CHECK (audience IN ('patient','doctor'))` — matches `enums.ts` `Audience` |
| `is_published` | `BOOLEAN` | `NOT NULL` (no default — the writer sets it explicitly; contract's `HelpArticleCreate` defaults to `false` at the DTO layer) |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT now()` (app sets on `PATCH`) |
| `deleted_at` | `TIMESTAMPTZ` | `NULL` — soft-delete |

Indexes (each names its query path):

| Index | Definition | Query path |
|---|---|---|
| `uq_help_articles_public_id` | `UNIQUE (public_id) WHERE deleted_at IS NULL` | external addressing — `GET/PATCH/DELETE /help-articles/{id}` resolve by `public_id`; enforces uniqueness among live rows |
| `idx_help_articles_audience_category` | `(audience, category) WHERE is_published = true AND deleted_at IS NULL` | **public list hot path** — `GET /help-articles?audience=&category=` (equality filters, scoped to published/live) |
| `idx_help_articles_created_at` | `(created_at) WHERE is_published = true AND deleted_at IS NULL` | default ordering + cursor pagination for the **unfiltered** published list (`GET /help-articles` sorted by `created_at`) |
| `idx_help_articles_title` | `(title) WHERE is_published = true AND deleted_at IS NULL` | supports `sortBy=title` from the allow-list (index-backed alphabetical browse) |

Notes:
- Cursor pagination tie-breaks the sort key with the PK `id` for a total order.
- The data-model summary lists `idx_help_articles_public_id` (non-unique) and
  `idx_help_articles_audience_category`, and does **not** show `deleted_at`. This spec **extends** that
  summary: (a) `public_id` is made `UNIQUE` (partial) since it is the external primary handle; (b)
  `deleted_at` is added for soft-delete (CLAUDE.md §13 rule 22 — `DELETE` must not hard-delete); (c) the
  partial indexes gain `AND deleted_at IS NULL`; (d) `idx_help_articles_created_at` / `idx_help_articles_title`
  back the default sort and the `sortBy` allow-list (decision #6). These deltas are flagged for a
  data-model reconciliation pass (§8); none change the HTTP contract.

---

## 3. API contract

Base path `/` (mounted under `/api`). Global default security is `cookieAuth` (user JWT); the two read
endpoints are explicitly public (`security: []`). Lists are cursor-paginated; state-changing routes carry
the Redis idempotency middleware (CLAUDE.md §10). DTOs are `class-validator`-decorated and validated via
`validateBody(Dto, req.body)`; responses are DTOs built with `.from(entity)` (never entities). Path `{id}`
is the **`public_id` UUID** (`pathPublicId`, decision #8).

### 3.1 `GET /help-articles` — list published articles (public)

- **Auth:** none (`security: []`).
- **Query:** `audience?` (`patient|doctor`), `category?` (string), `cursor?`, `limit?` (default 20, max
  100), `sortBy?` (default `created_at`), `sortOrder?` (`asc|desc`, default `desc`). `sortBy` is validated
  against the **allow-list** (§4 rule 6); an unlisted value → `400 ValidationError`.
- **Behavior:** returns **only** rows with `is_published = true AND deleted_at IS NULL`, optionally
  narrowed by `audience` / `category` equality.
- **Response 200** — `HelpArticleListResponse`: `{ success:true, data: HelpArticle[], meta: PageMeta }`.
  `HelpArticle = { id (public_id UUID), title, body, category, audience, isPublished, createdAt }`.
- **Meta:** `{ nextCursor|null, hasMore, count }` (fetch `limit + 1` to compute `hasMore`).
- **Status:** `200`.

### 3.2 `POST /help-articles` — create an article (admin)

- **Auth:** `authenticate` + `restrictTo('admin')`.
- **Idempotency:** `idempotency()` (non-strict, CLAUDE.md §10) — an `Idempotency-Key` header is honored
  when present (24h replay), not required. *Note:* the contract does not list an `Idempotency-Key`
  parameter on this operation — see §8.
- **Request DTO** `HelpArticleCreateDto`:

  | Field | Rules |
  |---|---|
  | `title` | `@IsString` `@IsNotEmpty` `@MaxLength(200)` |
  | `body` | `@IsString` `@IsNotEmpty` |
  | `category` | `@IsString` `@IsNotEmpty` `@MaxLength(80)` |
  | `audience` | `@IsEnum(Audience)` (`patient` \| `doctor`) |
  | `isPublished` | `@IsOptional` `@IsBoolean` (defaults to `false` when omitted — mirrors the contract) |

- **Response 201** — `HelpArticleResponse`: `{ success:true, data: HelpArticle }`.
- **Status / errors:** `201`; `400 ValidationError`; `401 Unauthorized`; `403 Forbidden`.

### 3.3 `GET /help-articles/{id}` — article detail (public)

- **Auth:** none (`security: []`).
- **Behavior:** resolves by `public_id`; returns the article **only** if
  `is_published = true AND deleted_at IS NULL`. Unpublished, soft-deleted, or unknown → `404`.
- **Response 200** — `HelpArticleResponse`.
- **Status / errors:** `200`; `404 HelpArticleNotFound`.

### 3.4 `PATCH /help-articles/{id}` — update an article (admin)

- **Auth:** `authenticate` + `restrictTo('admin')`.
- **Idempotency:** `idempotency()` (non-strict) per §10. *Note:* contract lists no `Idempotency-Key`
  parameter — see §8.
- **Behavior:** partial update by `public_id`; may flip `is_published` (publish/unpublish). Sets
  `updated_at = now()`. Resolves the target among live rows (`deleted_at IS NULL`).
- **Request DTO** `HelpArticleUpdateDto` (all optional; at least one field required):

  | Field | Rules |
  |---|---|
  | `title` | `@IsOptional` `@IsString` `@IsNotEmpty` `@MaxLength(200)` |
  | `body` | `@IsOptional` `@IsString` `@IsNotEmpty` |
  | `category` | `@IsOptional` `@IsString` `@IsNotEmpty` `@MaxLength(80)` |
  | `audience` | `@IsOptional` `@IsEnum(Audience)` |
  | `isPublished` | `@IsOptional` `@IsBoolean` |

- **Response 200** — `HelpArticleResponse`.
- **Status / errors:** `200`; `400 ValidationError` (bad body or non-UUID `id`); `401 Unauthorized`;
  `403 Forbidden`; `404 HelpArticleNotFound`.

### 3.5 `DELETE /help-articles/{id}` — delete an article (admin)

- **Auth:** `authenticate` + `restrictTo('admin')`.
- **Idempotency:** `idempotency()` (non-strict) per §10.
- **Behavior:** **soft-delete** — sets `deleted_at = now()` (never a hard `DELETE`, §1). A repeat delete
  of an already-deleted `public_id` → `404` (no live row).
- **Response:** `204 No Content` (empty body).
- **Status / errors:** `204`; `401 Unauthorized`; `403 Forbidden`; `404 HelpArticleNotFound`.

---

## 4. Business rules (unit-test each)

1. **Public sees only published** — `GET /help-articles` and `GET /help-articles/{id}` filter
   `is_published = true AND deleted_at IS NULL`. An unpublished article never appears in the list and
   yields `404` on detail (indistinguishable from "does not exist" — no existence leak).
2. **Admin-only writes** — `POST` / `PATCH` / `DELETE` require `role === 'admin'` from the verified JWT
   (`restrictTo('admin')`). An authenticated non-admin → `403`; an unauthenticated caller → `401`. Role is
   never read from client input / `X-User-Id`.
3. **Create defaults to unpublished** — when `isPublished` is omitted, the article is created with
   `is_published = false` (draft); it becomes public only after an explicit publish (create with
   `isPublished:true`, or `PATCH { isPublished:true }`).
4. **Publish/unpublish is a `PATCH`** — flipping `is_published` toggles public visibility with no separate
   endpoint; `updated_at` is bumped on every `PATCH`.
5. **`audience`/`category` filter** — the list applies `audience` and/or `category` as **equality**
   filters (both optional, combinable); results stay scoped to published/live rows and hit
   `idx_help_articles_audience_category`. An `audience` outside `{patient,doctor}` → `400`.
6. **`sortBy` allow-list** (decision #6) — accepted sort columns are **`created_at`** (default) and
   **`title`** (both index-backed, partial-indexed to the published/live set); any other value → `400`
   before the query runs. `sortOrder ∈ {asc,desc}` (default `desc`). Column is chosen from a server-side
   whitelist, never interpolated from input.
7. **External addressing** — detail/update/delete resolve the row by `public_id`; a syntactically invalid
   UUID → `400`, a well-formed-but-absent (or soft-deleted / for public reads, unpublished) UUID →
   `404 HelpArticleNotFound`. The numeric `id` is never accepted from clients.
8. **Soft-delete only** — `DELETE` sets `deleted_at`; the row is retained and excluded from every read
   path by the partial indexes. Hard delete is never exposed (CLAUDE.md §13 rule 22). Re-deleting an
   already-deleted article → `404`.
9. **Single-row writes, no transaction** — each write touches one `help_articles` row; there is no
   multi-table write in this module, so no explicit `trx` is needed (still routed through the service,
   which throws `AppError`).

---

## 5. Error codes

Stable `AppError` instances (`app/help/errors.ts`), matching the shared envelope
`{ success:false, error:{ code, message, correlationId } }` (CLAUDE.md §16).

| ErrorName (`code`) | HTTP | When |
|---|---|---|
| `HelpArticleNotFound` | 404 | detail/update/delete target `public_id` is unknown, soft-deleted, or (on public detail) unpublished |
| `ValidationError` | 400 | shared — `validateBody` failure, non-UUID path id, bad `audience`, or `sortBy` not in the allow-list |
| `Unauthorized` | 401 | shared — missing/invalid user JWT on a write |
| `Forbidden` | 403 | shared — authenticated non-admin on a write |

Module instances:
```ts
export const HelpArticleNotFoundError = new AppError("HelpArticleNotFound", 404);
```
(`ValidationError` / `Unauthorized` / `Forbidden` are shared platform errors raised by
`validateBody` / `authenticate` / `restrictTo`, not redeclared here.)

---

## 6. Security

- **AuthN:** user JWT validated locally against Identity's shared public key (`authenticate`); no
  per-request network call. `GET /help-articles` and `GET /help-articles/{id}` are intentionally
  unauthenticated (public content).
- **AuthZ:** deny-by-default. Writes require `restrictTo('admin')`; the `admin` capability is the JWT
  `role` claim (PRD decision #1), resolved from the verified token, never from client input. No ownership
  dimension (content is global, not user-owned).
- **Idempotency:** `POST` / `PATCH` / `DELETE` run the Redis idempotency middleware (non-strict); a
  replayed `Idempotency-Key` returns the cached response for 24h.
- **Input safety:** `sortBy` is chosen from a server-side allow-list (no dynamic SQL identifiers);
  `audience` is a CHECK-backed enum; no `SELECT *`; every filter/sort is index-backed.
- **Rate limiting:** the public reads inherit the platform's public-read rate limit (shared with discovery
  search, CLAUDE.md §15); help content is cache-friendly (small, mostly static).
- **Logging / data:** structured JSON with `correlationId`; no secrets. This module holds **no clinical
  data or PII** — help content is public FAQ/how-to; no `AuditLog` write is required (auditing is reserved
  for clinical-record and privileged clinical actions, §15).

---

## 7. Out of scope

- **Admin listing/reading of unpublished drafts** — the contract exposes no authenticated list/detail
  endpoint for unpublished articles (see §8); this spec implements the public, published-only surface plus
  admin writes only.
- **Article versioning / revision history / scheduled publish** — not in the contract or data-model;
  edits are in-place with `updated_at` (no amendment table, unlike `medical_records`).
- **Slug / SEO handle** — neither the contract's `HelpArticle` schema nor the data-model carries a `slug`;
  addressing is by `public_id` UUID only. Adding one needs a contract + data-model change (an ADR).
- **Rich-content rendering, attachments, i18n/localization** — `body` is plain `TEXT`; no file surface,
  no per-language variants.
- **Everything in CLAUDE.md §19** (auth/account state, payments, clinical records, video, notifications,
  the Phase-2 AI "help RAG" service — a separate future service).

---

## 8. Open questions

1. **Admin visibility of unpublished articles (contract gap).** Public read is gated to
   `is_published = true`, but the contract provides no **authenticated** list or detail endpoint for an
   admin to review drafts they created (`GET /help-articles` and `GET /help-articles/{id}` are
   `security: []`). Options: (a) let `GET /help-articles/{id}` return unpublished rows **when the caller
   presents a valid admin JWT** (optional-auth branch); (b) add an admin-scoped `?status=all` query or a
   separate admin list. Resolution taken here: **published-only on both public reads** (conservative,
   matches "public sees only published"); admin draft review needs a contract addition (contract wins).
2. **`sortBy`/`sortOrder` not advertised on `GET /help-articles` (contract gap).** Decision #6 mandates a
   `sortBy` allow-list on every list, and this spec implements `{created_at,title}` + `sortOrder`, but the
   contract's `help` list operation lists only `audience`, `category`, `cursor`, `limit`. Resolution:
   implement the allow-listed sort (safe superset — defaults to `created_at desc`); if the contract should
   advertise `sortBy`/`sortOrder`, add the `$ref` parameters there (contract wins).
3. **`Idempotency-Key` not advertised on the `help` writes (contract gap).** CLAUDE.md §10 wires
   idempotency on all writes; the contract's `POST`/`PATCH`/`DELETE` for `help` list no `Idempotency-Key`
   parameter (unlike specialties/other writes). Resolution: apply `idempotency()` **non-strict** (header
   optional); advertise the parameter on these operations if the contract should reflect it.
4. **Data-model reconciliation.** The `help_articles` summary in `docs/architecture/data-model.md` omits
   `deleted_at`, shows `idx_help_articles_public_id` as non-unique, and lists no `created_at`/`title`
   index. This spec adds soft-delete, makes `public_id` a partial-unique index, and adds the two sort
   indexes (§2.1 notes). Confirm and fold these into the data-model on the next architecture pass
   (non-blocking; no HTTP-contract impact).

---

## 9. Files the developer creates (module skeleton, CLAUDE.md §5)

```
src/app/help/
  entity/help-article.entity.ts            # plain class, Partial ctor, no decorators
  dto/help-article-create.dto.ts           # HelpArticleCreateDto (class-validator)
  dto/help-article-update.dto.ts           # HelpArticleUpdateDto (partial; at least one field)
  dto/help-article-response.dto.ts         # static from(entity) → { id, title, body, category, audience, isPublished, createdAt }
  repository/help-article.repository.ts     # HELP_ARTICLE_COLUMNS + toEntity; insert / findPublishedByPublicId / findLiveByPublicId / updateByPublicId / softDeleteByPublicId / listPublished (conn?: Knex = db); no SELECT *
  service/help-article.service.ts          # @injectable(); create/update/softDelete/getPublic/listPublic; registered in container
  controller/help-article.controller.ts    # @injectable(); arrow methods; validate→service→DTO→sendSuccess/sendPaginated; catch→next
  routes.ts                                # GET (public list) · POST (admin+idempotency) · GET /{id} (public) · PATCH (admin+idempotency) · DELETE (admin+idempotency)
  enums.ts                                 # Audience { PATIENT='patient', DOCTOR='doctor' } — matches the CHECK constraint
  errors.ts                                # HelpArticleNotFoundError
  types.ts                                 # HelpArticleRow, HelpArticleListQuery, HELP_ARTICLE_SORTABLE allow-list const ['created_at','title']

src/migrations/
  <ts>_create_help_articles.ts             # raw SQL: table + audience CHECK + uq_help_articles_public_id (partial) + idx_audience_category / idx_created_at / idx_title (partial, WHERE is_published AND deleted_at IS NULL)
```
Then mount the router in `src/routes.ts`. Tests: `tests/unit/help/*` (rules 1-9) and
`tests/integration/help.integration.test.ts` (public list published-only, `audience`/`category` filter,
unlisted `sortBy` → 400, admin create draft → not in public list → publish → appears, non-admin write →
403, unauthenticated write → 401, admin soft-delete → gone from list + 404 detail, re-delete → 404).

---

## As-built

_Empty — populated after implementation (`/develop` → `/update-docs`)._
