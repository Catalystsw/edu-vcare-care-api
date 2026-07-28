---
title: Audit — Spec
owner: care-team
service: care-service
module: audit
status: approved
diataxis: reference
last_verified: 2026-07-28
tags: [module, audit, spec, us1, security, observability]
related: [brainstorm, tasks, manual-qa, security-and-privacy, observability, data-model]
---

# Audit — Spec

> **Contract is the source of truth.** This spec mirrors [`contracts/openapi.yaml`](../../contracts/openapi.yaml)
> (tag `audit`, schema `AuditLog`). On any conflict the contract wins; divergences are called out in
> **§8 Open questions**. Platform-altitude context (why audit is a platform concern) lives in the hub
> ([`../vcare-hub`](../../../vcare-hub)); this doc is Care-scoped.

## 1. Overview

The `audit` module owns the **immutable trail** of privileged and clinical actions in Care. It is
cross-cutting infrastructure delivered in **US1** because two later stories depend on its writer:

- **US2 (admin)** — approve / reject / suspend a doctor writes an audit entry.
- **US5 (records)** — every clinical-record access (read, create, amend, attachment add/remove)
  writes an audit entry, and per CLAUDE.md §13 a **failed audit write must fail the access**.

The module provides two things:

1. **A reusable writer** — `AuditService.record(entry, conn?)` — the single seam every privileged or
   clinical code path calls. It composes into a caller-supplied transaction so the audit row and the
   audited write commit atomically when required.
2. **An admin query surface** — `GET /audit-logs` — cursor-paginated, admin-only, filterable, exposing
   **ids/context only** (never clinical content or PII).

**Owns:** the `audit_logs` table, `AuditService`, `AuditEntry`/enums, the audit controller + route.

**Key principles**
- **Append-only.** No update path, no soft-delete, no `updated_at`. Corrections are new rows, never edits.
- **No clinical content / PII, ever.** `metadata` carries ids and context only (`recordId`,
  `consultationId`, `documentType`, `reason` codes) — never `diagnosisText`, notes, names, emails.
  This mirrors the "no clinical data/PII in logs" rule (CLAUDE.md §8, §15;
  [`observability.md`](../architecture/observability.md) §1) — the audit trail is the *only* durable
  record of clinical access, but it records the *fact* of access, not its contents.
- **Audit failure fails the access** on clinical paths (CLAUDE.md §13, §15) — a write that cannot be
  audited must not proceed; the caller surfaces the error and it is alerted
  ([`observability.md`](../architecture/observability.md) §4).
- **Numeric ids** address audit rows (decision #8): `audit_logs` has **no `public_id`** — it is
  internal/admin-only and never externally addressed. `actorUserId`/`entityId` are numeric int64.

**Dependencies**
- `lib/knex` (`db`, transactions), `lib/di` (token + registration), `lib/auth`
  (`authenticate`, `restrictTo('admin')`), `lib/http` (`sendSuccess`, `sendPaginated`, cursor parsing),
  `lib/logger`. No cross-module repository access — callers reach audit only through `AuditService`.
- **Consumers** (later stories) inject `AuditService` and call `.record(...)`; they never touch
  `audit_logs` directly.

## 2. Database schema

Migration: `src/migrations/20260728000000_create_audit_logs.ts` — raw SQL (`knex.raw`), append-only,
with a real `down()` (`DROP TABLE audit_logs CASCADE`). Mirrors
[`data-model.md`](../architecture/data-model.md) → `audit_logs`.

### `audit_logs` (append-only)

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL PRIMARY KEY` | numeric id; no `public_id` (internal/admin only — decision #8) |
| `actor_user_id` | `BIGINT NOT NULL` | Identity `user_id` of the actor — a **reference**, never an FK to Identity |
| `action` | `VARCHAR(80) NOT NULL` | dotted verb matching `enums.ts` `AuditAction` (e.g. `record.read`) |
| `entity_type` | `VARCHAR(60) NOT NULL` | matching `enums.ts` `AuditEntityType` (e.g. `medical_record`) |
| `entity_id` | `BIGINT NULL` | numeric id of the audited row; null when not row-scoped |
| `metadata` | `JSONB NOT NULL DEFAULT '{}'::jsonb` | ids/context only — **no clinical content or PII** |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | UTC; the only timestamp — no `updated_at` |

**No `updated_at`, no `deleted_at`.** Append-only by design; there is no service or SQL path that
`UPDATE`s or `DELETE`s a row.

> **Defaults note (deliberate).** CLAUDE.md §7 forbids defaults on *critical* columns; `created_at`
> and `metadata` are the two conventional exceptions carried by [`data-model.md`](../architecture/data-model.md):
> `created_at DEFAULT now()` is a server-authoritative audit timestamp (never client-supplied), and
> `metadata DEFAULT '{}'` guarantees a non-null JSON object. `actor_user_id`, `action`, `entity_type`
> carry **no default** and are `NOT NULL`.

### Indexes (each names its query path)

| Index | Definition | Query path served |
|---|---|---|
| `idx_audit_logs_entity_type_entity_id` | `(entity_type, entity_id)` | "trail for one resource" — `GET /audit-logs?entityType=&entityId=`; equality-then-equality composite |
| `idx_audit_logs_actor_user_id` | `(actor_user_id)` | "everything one actor did" — `GET /audit-logs?actorUserId=` |
| `idx_audit_logs_created_at` | `(created_at DESC)` | time-ordered admin read + default sort/keyset cursor (`created_at DESC, id DESC`) |

`action` has no dedicated index: it is a low-selectivity filter always narrowed by one of the above
(or the time scan); a standalone index would not be chosen. Flagged in §8 if usage shows otherwise.

There are **no foreign keys** — `actor_user_id`/`entity_id` are numeric references (Identity `user_id`
and cross-module ids); Care never FKs to Identity, and audit must survive the soft-delete of any row it
references, so it does not FK to Care tables either.

## 3. API contract

Public routes mount under `/api` (contract server). One endpoint in this module.

### `GET /audit-logs` — query the audit trail

- **Auth:** cookie user JWT (`authenticate`) **+ `restrictTo('admin')`**. Deny-by-default.
- **Idempotency:** n/a (read).
- **Pagination:** cursor-based (`sendPaginated`). `limit` default 20, max 100. Keyset cursor over
  `(created_at DESC, id DESC)`; fetch `limit + 1` to compute `hasMore`.
- **Sort:** fixed `created_at DESC, id DESC`. The contract declares **no `sortBy`/`sortOrder`** params
  for this endpoint, so none are accepted (see §8 for the decision-#6 divergence).
- **Query filters** (all optional, AND-combined; validated):

  | Param | Type | Rule |
  |---|---|---|
  | `entityType` | string | `IsString`, `MaxLength(60)`; when set with `entityId`, uses the composite index |
  | `entityId` | integer int64 | `IsInt` (coerced), `Min(1)` |
  | `actorUserId` | integer int64 | `IsInt` (coerced), `Min(1)` |
  | `action` | string | `IsString`, `MaxLength(80)` |
  | `cursor` | string | opaque, from prior `meta.nextCursor` |
  | `limit` | integer | `1..100`, default 20 |

- **Response `200`** — `AuditLogListResponse` (mirrors contract):
  ```json
  {
    "success": true,
    "data": [
      { "id": 1024, "actorUserId": 55, "action": "record.read",
        "entityType": "medical_record", "entityId": 800,
        "metadata": { "consultationId": 42 }, "createdAt": "2026-07-28T10:00:00Z" }
    ],
    "meta": { "nextCursor": "eyJ...", "hasMore": true, "count": 20 }
  }
  ```
  `AuditLogResponseDto` exposes **only** `id, actorUserId, action, entityType, entityId, metadata,
  createdAt` — no clinical fields exist on the row, so none can leak.
- **Status codes:** `200` ok · `400` invalid filter (`BadRequest`) · `401` `Unauthorized` (no/invalid
  JWT) · `403` `Forbidden` (authenticated non-admin).

> **The writer is not an HTTP endpoint.** `AuditService.record(...)` is an in-process seam only; there
> is no `POST /audit-logs`. Entries are created solely by trusted server-side code.

## 4. Business rules (unit-test each)

1. **Append-only** — `AuditService` exposes `record` and query reads only; there is **no** `update`,
   `patch`, or `delete` method, and the repository issues only `INSERT` and `SELECT`. (Assert no
   update/delete path exists.)
2. **Writer composes into a passed transaction** — `record(entry, trx)` inserts on `trx`; if the caller
   later rolls back, the audit row rolls back with the audited write (atomic-when-required). Called
   without `conn`, it writes autonomously on the shared `db`.
3. **Audit failure fails the access (clinical path)** — when the insert throws, `record` throws
   `AuditWriteFailedError` (does **not** swallow); the calling clinical read/write therefore fails and
   returns an error envelope. (Unit test: repo insert rejects ⇒ `record` rejects ⇒ caller does not
   proceed.) This is the security-critical invariant from CLAUDE.md §13/§15.
4. **Metadata carries no clinical content / PII** — `record` persists `metadata` as given; the
   *contract with callers* (documented here and enforced in review/tests of consumer modules) is that
   only ids/context go in. The audit module provides an `AuditMetadata` type = `Record<string, string |
   number | boolean | null>` to discourage embedding objects/free clinical text. (Unit test: a record
   entry's metadata contains `recordId`/`consultationId`, never `diagnosisText`/notes.)
5. **Admin-only query** — `GET /audit-logs` rejects a non-admin JWT with `403` and an anonymous request
   with `401`, before any DB read.
6. **Filters are index-backed and injection-safe** — filters are applied via Knex parameter binding
   (`where`), never string-concatenated; `entityType`+`entityId` together hit
   `idx_audit_logs_entity_type_entity_id`; `actorUserId` hits `idx_audit_logs_actor_user_id`.
7. **Fixed ordering** — results are always `created_at DESC, id DESC`; no client-supplied sort field is
   honored (contract has no `sortBy`), preventing an un-indexed/injection-prone sort path.

## 5. Error codes

Stable `AppError` instances in `src/app/audit/errors.ts` (name = wire `code`; §16 envelope). Guard
errors (`Unauthorized`, `Forbidden`) come from `lib/auth` and are listed for completeness.

| ErrorName | HTTP | When |
|---|---|---|
| `AuditWriteFailed` | 500 | `AuditService.record` could not persist the entry — propagated so the audited (clinical) access fails. Alerted (observability §4). |
| `Unauthorized` | 401 | `GET /audit-logs` with no/invalid user JWT (from `lib/auth`). |
| `Forbidden` | 403 | `GET /audit-logs` by an authenticated non-admin (from `lib/auth` `restrictTo`). |
| `BadRequest` | 400 | Invalid query filter (`validateBody`/query DTO). |

## 6. Security

- **Query endpoint:** `authenticate` (RS256 verify-only, cookie JWT) → `restrictTo('admin')`;
  deny-by-default. Role comes from the verified JWT, never a header/body
  ([`security-and-privacy.md`](../architecture/security-and-privacy.md) §1–2).
- **Confidentiality:** the audit trail records the *fact* of clinical access, not its content — the
  response DTO has no clinical field. Admins may read the trail (`action`/ids) but this is **not**
  reading clinical notes (§13.19 preserved).
- **No PII/clinical data in `metadata` or logs** — the writer must never be handed clinical text; the
  `AuditMetadata` type constrains values to scalars. Audit failures are logged with ids/context only.
- **Actor integrity:** `actor_user_id` is set by callers from the **verified JWT subject**
  (`req.user.id`), never from client input — audit cannot be spoofed via `X-User-Id`.
- **No mutation surface:** no create/update/delete HTTP route; entries originate only from trusted
  in-process calls. No signed-URL surface (no files).
- **Rate limiting:** not required (admin-authenticated, low-volume, read-only).

## 7. Out of scope

- **Emitting** audit entries for specific actions — the *writer* ships here; the *call sites* ship with
  their modules (US2 admin actions, US5 record access). This spec defines the seam and the enums, not
  the consumers.
- **Log aggregation / SIEM export / retention policy / tamper-proofing (hash chaining)** — operational
  concerns; not in Phase 1. (Retention flagged in §8.)
- **`public_id` / external addressing of audit rows** — intentionally excluded (decision #8).
- **Anything the platform owns** (cross-service audit correlation, central log store) → hub.

## 8. Open questions

1. **Contract vs decision #6 (`sortBy` allow-list).** Decision #6 mandates a per-list `sortBy`
   allow-list, but the contract's `GET /audit-logs` declares **only** `cursor` + `limit` + the four
   filters — **no `sortBy`/`sortOrder`**. This spec follows the **contract** (fixed `created_at DESC`).
   If a `sortBy` is later wanted, the allow-list is `{created_at}` (the only indexed sort column) and
   the contract must be updated first. **Needs a human call:** keep audit sort fixed (recommended), or
   amend the contract to add a `created_at`-only `sortBy`?
2. **Retention.** How long are `audit_logs` kept, and is there a partitioning/archival strategy for a
   high-volume append-only table? Out of scope for US1; flag for ops/hub before volume grows.
3. **`action` index.** Left unindexed (low selectivity, always narrowed by entity/actor/time). Revisit
   if an `action`-only admin query pattern emerges.

## 9. As-built

_Built 2026-07-28 (US1). Matches this spec and the contract (tag `audit`); no divergences._

**Files** (all under `src/app/audit/` unless noted):
- `src/migrations/20260728000000_create_audit_logs.ts` — `audit_logs` (append-only: no
  `updated_at`/`deleted_at`, no FKs) + 3 indexes (`entity_type,entity_id`; `actor_user_id`;
  `created_at DESC`), each commented with its query path. Real `down()` (`DROP TABLE … CASCADE`).
- `enums.ts` — `AuditAction`, `AuditEntityType` (starter values per appendix).
- `types.ts` — `AuditMetadata` (scalar-valued), `AuditEntry`, `AuditLogFilter`, `AuditLogCursor`,
  `AuditLogPageParams`, `Page<T>`, `AuditLogRow`.
- `entity/audit-log.entity.ts` — `AuditLog` plain class.
- `dto/audit-log-query.dto.ts` — `AuditLogQueryDto` (`class-validator`, `@Type` coercion, `limit`
  1..100). `dto/audit-log-response.dto.ts` — `AuditLogResponseDto.from(entity)` (ids/context only).
- `repository/audit-log.repository.ts` — `insertAuditLog(entry, conn?)`,
  `queryAuditLogs(filter, page, conn?)`; `AUDIT_LOG_COLUMNS` (no `SELECT *`); opaque base64url
  keyset cursor over `(created_at DESC, id DESC)` via a bound `whereRaw('(created_at, id) < (?, ?)')`.
- `service/audit.service.ts` — `AuditService.record(entry, conn?)` / `list(query)`; throws
  `AuditWriteFailedError`; DI token `AuditService`.
- `controller/audit.controller.ts` — `AuditController.list`; DI token `AuditController`.
- `routes.ts` — `GET /audit-logs` → `authenticate` + `restrictTo('admin')`; mounted at
  `/api/audit-logs` in `src/routes.ts`. Registered in `lib/di/container.ts` + `lib/di/tokens.ts`.

**Signatures (US2/US5 depend on these):**
- `record(entry: AuditEntry, conn?: Knex): Promise<void>` — composes into a passed trx (atomic with
  the audited write); a failure throws `AuditWriteFailedError` and is **not** swallowed, so the
  audited access fails.
- `list(query: AuditLogQueryDto): Promise<Page<AuditLog>>` — cursor-paginated, fixed
  `created_at DESC, id DESC` ordering.

**Tests:** unit `tests/unit/audit/{audit.service,audit.repository,audit-guard}.test.ts` (19 tests) +
integration `tests/integration/audit.integration.test.ts` (admin list, composite-filter, 403, 401).
`npm run typecheck` clean; `npm test` 31/31 green (12 pre-existing preserved).

**Notes/decisions realized:** cursor rejects malformed input with `BadRequest` (`InvalidCursorError`);
metadata is JSON-serialized for the `jsonb` column and constrained to scalars by `AuditMetadata`;
open question §8 #1 resolved in favor of the contract (fixed sort, no `sortBy`).

---

### Appendix — module skeleton (CLAUDE.md §5)

Files under `src/app/audit/` (register service + controller in `lib/di/container.ts`, mount route in
`src/routes.ts`):

| File | Contents |
|---|---|
| `entity/audit-log.entity.ts` | `AuditLog` plain class, `constructor(Partial<AuditLog>)`, no decorators/DB: `id, actorUserId, action, entityType, entityId, metadata, createdAt`. |
| `dto/audit-log-query.dto.ts` | request query DTO — `class-validator` (`@IsOptional`, `@IsString/@MaxLength`, `@IsInt/@Min`, `@Type` coercion) for `entityType, entityId, actorUserId, action` (+ shared cursor/limit). |
| `dto/audit-log-response.dto.ts` | response DTO, static `from(entity)`; fields `id, actorUserId, action, entityType, entityId, metadata, createdAt` only. |
| `repository/audit-log.repository.ts` | exported **functions**, each `conn: Knex = db`; `AUDIT_LOG_COLUMNS` const + private `toEntity(row)`; **never `SELECT *`**. `insertAuditLog(entry, conn)` (INSERT) + `queryAuditLogs(filter, page, conn)` (keyset SELECT). |
| `service/audit.service.ts` | `@injectable() AuditService` — `record(entry, conn?)` and `list(query)`; throws `AuditWriteFailedError`. Registered in `container.ts`. |
| `controller/audit.controller.ts` | `@injectable()`, arrow methods; validate query → `service.list` → map to DTO → `sendPaginated`; `catch(err){next(err)}`. |
| `routes.ts` | `GET /audit-logs` → `authenticate`, `restrictTo('admin')`, `controller.list`; controller resolved from DI. |
| `enums.ts` | `AuditAction` (string enum; values match `VARCHAR(80)`) + `AuditEntityType` (match `VARCHAR(60)`). Append-only extended by consumer stories. Starter values: actions `record.read`, `record.create`, `record.amend`, `record.update`, `record.attachment.add`, `record.attachment.remove`, `doctor.approve`, `doctor.reject`, `doctor.suspend`; entity types `medical_record`, `record_attachment`, `consultation`, `doctor_profile`, `patient_profile`, `specialty`, `help_article`. |
| `errors.ts` | exported `AppError` instances — `AuditWriteFailedError = new AppError("AuditWriteFailed", 500)`. |
| `types.ts` | `AuditEntry`, `AuditMetadata`, `AuditLogFilter`, `AuditLogRow` (no inline types in service/controller/repo — §6). |

### Appendix — the writer seam (US2/US5 depend on this signature)

```ts
// src/app/audit/types.ts
export type AuditMetadata = Record<string, string | number | boolean | null>;

export type AuditEntry = {
  actorUserId: number;          // Identity user_id, from the verified JWT subject — never client input
  action: AuditAction;          // enums.ts — persisted to action VARCHAR(80)
  entityType: AuditEntityType;  // enums.ts — persisted to entity_type VARCHAR(60)
  entityId: number | null;      // numeric id of the audited row, or null when not row-scoped
  metadata?: AuditMetadata;     // ids/context only — NEVER clinical content or PII; defaults to {}
};

// src/app/audit/service/audit.service.ts
@injectable()
export class AuditService {
  // Pass `conn` (a trx) to make the audit row atomic with the audited write.
  // Omit it to write autonomously on the shared db.
  // On the clinical-access path a rejection MUST propagate so the access fails (CLAUDE.md §13/§15).
  record(entry: AuditEntry, conn?: Knex): Promise<void>;

  list(query: AuditLogQueryDto): Promise<Page<AuditLog>>;
}
```

**Usage contract for consumers (US2/US5):**
- Clinical **writes** that must be atomic (create/amend record, add/remove attachment): call
  `record(entry, trx)` **inside** the service's transaction so audit + write commit or roll back together.
- Clinical **reads** (`GET /records/:id`, list records): call `record(entry)` (autonomous) and `await`
  it **before returning** the clinical payload — if it rejects, the read fails.
- Admin actions (approve/reject/suspend): call `record(entry, trx)` within the action's transaction.
- Populate `actorUserId` from `req.user.id`; put only ids/context in `metadata`.
