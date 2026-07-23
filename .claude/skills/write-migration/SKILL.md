---
name: write-migration
description: Use when writing, adding, or altering a Knex + PostgreSQL database migration in this service — creating a table, adding a column/index/foreign key, or choosing a column datatype (int2 vs int vs bigint vs uuid, money, timestamps, enum-like columns). Covers raw-SQL migration structure, naming conventions, indexing rules, datatype selection, TIMESTAMPTZ, soft-delete, and exclusion constraints for non-overlap (e.g. a doctor's consultations).
---

# Writing a Migration

## Overview

Migrations are **raw SQL** in Knex `up`/`down` functions, one file per change, named `YYYYMMDDHHMMSS_<description>.ts`. Schema builder (`knex.schema.createTable`) is **forbidden** — always `knex.raw`.

**Core principle:** a migration is append-only history. Once committed and run anywhere, never edit it — write a new migration. Every `up` needs a real `down`.

## vcare rules (stricter than the generic baseline)
- **All timestamps are `TIMESTAMPTZ`** (stored UTC). Never bare `TIMESTAMP` — the platform is multi-timezone (doctor tz vs patient tz) and a naive column silently drops the offset. Rendering into a user's timezone happens in the app, never in the column.
- **Soft-delete, never hard-delete** profiles and records: add `deleted_at TIMESTAMPTZ` (nullable, no default). Uniqueness that must ignore deleted rows uses a **partial** unique index (`... WHERE deleted_at IS NULL`). Hard delete is never exposed.
- **Non-overlap is a DB invariant, not app logic.** Any "these rows may not overlap in time for the same owner" rule (a doctor's consultations) uses a Postgres **exclusion constraint** (`btree_gist`) — see below. An app-level "is the slot free?" check races under concurrent bookings; the DB constraint cannot.
- **Money** stays `INT` minor units + `currency VARCHAR(3)`; never `DECIMAL`/`FLOAT`.

## When to use

- Creating a table, or adding/altering/dropping a column, index, constraint, or FK
- Deciding a column's datatype (the datatype table below is the reference)
- Reviewing a migration for convention compliance

## Workflow

```
- [ ] 1. Generate the file: npm run migrate:make <description>
- [ ] 2. Write up() in raw SQL (table → constraints → indexes, each index commented)
- [ ] 3. Write a real down() that reverses up() (DROP ... CASCADE for tables)
- [ ] 4. Run it: npm run migrate   (verify: npm run migrate:status)
- [ ] 5. Roll back and re-apply once to prove down() works: npm run migrate:rollback && npm run migrate
```

Commands (from `package.json`, run via `src/lib/knex/knexfile.ts`):

| Action | Command |
|---|---|
| Generate file | `npm run migrate:make <description>` |
| Apply pending | `npm run migrate` |
| Roll back last batch | `npm run migrate:rollback` |
| Show status | `npm run migrate:status` |

## Table skeleton (canonical)

```ts
import type {Knex} from "knex";

/**
 * One-line intent: what this table models and any non-obvious invariant.
 */
export async function up(knex: Knex): Promise<void> {
    await knex.raw(`
        CREATE TABLE orders (
            id BIGSERIAL PRIMARY KEY,
            public_id UUID NOT NULL DEFAULT gen_random_uuid(),
            customer_id BIGINT NOT NULL,
            status VARCHAR(20) NOT NULL CHECK (status IN ('pending','confirmed','shipped','delivered','cancelled')),
            total INT NOT NULL,
            currency VARCHAR(3) NOT NULL DEFAULT 'USD',
            notes TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            confirmed_at TIMESTAMPTZ,

            CONSTRAINT fk_orders_customer_id FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
            CONSTRAINT uq_orders_public_id UNIQUE (public_id)
        );
    `);

    // public lookups by external id
    await knex.raw(`CREATE INDEX idx_orders_public_id ON orders (public_id);`);
    // list a customer's orders newest-first (equality col, then range col DESC).
    // Its leading column (customer_id) also covers the FK, so no separate idx_orders_customer_id.
    await knex.raw(`CREATE INDEX idx_orders_customer_id_created_at ON orders (customer_id, created_at DESC);`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP TABLE IF EXISTS orders CASCADE;`);
}
```

## Datatype selection

Pick the **smallest correct** type, but default to the conventional one below unless you have a concrete reason to deviate. Integer alignment means `int2` rarely saves real bytes on a wide row — do not micro-optimize.

| Need | Use | Notes |
|---|---|---|
| Primary key | `BIGSERIAL` (int8) | Always. Never expose it externally. |
| Foreign key column | `BIGINT` | Must match the referenced PK width (int8). |
| Public / external identifier | `UUID` + `DEFAULT gen_random_uuid()` | `public_id`. Give it `uq_` + `idx_`. **UUID is never the PK** — internal int8 PK + external UUID. |
| Money / prices / totals | `INT` (minor units) | Cents/piasters. **Never `DECIMAL`/`FLOAT`.** int4 max ≈ $21.4M in cents — if a column can exceed that, use `BIGINT`. Store `currency VARCHAR(3)` alongside. |
| Discount rate / percentage | `INT` basis points | e.g. `discount_bps` where 10000 = 100%. Exact, no float drift. |
| Small bounded count (quantity, threshold) | `INT` | Default. Only reach for `SMALLINT` (int2, ±32767) on a genuinely tiny domain in a very large table. |
| Large count / anything that can exceed 2.1B | `BIGINT` (int8) | int4 max ≈ 2.14B. |
| Enum-like status | `VARCHAR(n) NOT NULL CHECK (col IN (...))` | Values MUST match the TS string enum in `enums.ts`. **Do not** use native Postgres `ENUM` type — it is painful to alter. `TEXT ... CHECK` is also fine. |
| Boolean flag | `BOOLEAN NOT NULL` | Column name prefixed `is_` (`is_active`). Give it a default only if truly safe. |
| Short/medium string | `VARCHAR(n)` | Realistic cap: names `VARCHAR(100/255)`, email `VARCHAR(255)`, currency `VARCHAR(3)`. |
| Long / unbounded text | `TEXT` | Descriptions, notes, reasons. (`VARCHAR` and `TEXT` perform identically; `n` is just a constraint.) |
| Timestamp | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | `created_at`, `updated_at`. Event timestamps that model absence are nullable: `confirmed_at TIMESTAMPTZ` (no NOT NULL, no default). |
| Exact non-money decimal (rare) | `NUMERIC(p, s)` | Only when the value is genuinely fractional and exact. Never for money (use int minor units). Never `FLOAT`/`REAL` for exact values. |
| Flexible/semi-structured blob (rare) | `JSONB` | Only when the shape is genuinely dynamic. If you filter/join on a field, model it as a real column instead. |

### `int2` vs `int` vs `bigint` — the short rule
- **`BIGINT` (int8)** — PKs, FK columns, and any counter that could realistically exceed ~2.1 billion.
- **`INT` (int4)** — the default for money (minor units), quantities, thresholds, basis points. Covers ±2.14B.
- **`SMALLINT` (int2)** — only a deliberate space optimization for a tiny bounded domain (0–255-ish) in a high-row-count table. Usually not worth it; prefer `INT`.

## Naming conventions

| Object | Pattern | Example |
|---|---|---|
| Table | plural `snake_case` | `order_items` |
| Column | `snake_case`, booleans `is_` | `shipping_address_id`, `is_active` |
| Timestamp column | `created_at`, `updated_at`, `<verb>_at` | `confirmed_at`, `cancelled_at` |
| Primary key | `id BIGSERIAL` | — |
| Foreign key constraint | `fk_<table>_<col>` | `fk_orders_customer_id` |
| Unique constraint | `uq_<table>_<col>[_<col>]` | `uq_products_slug` |
| Check constraint | `chk_<table>_<what>` | `chk_products_type` |
| Index | `idx_<table>_<col>[_<col>]` | `idx_orders_status_created_at` |

## Indexing rules

- **Add an index only to support a query that exists in code**, and put a comment above it naming that query path.
- **Every FK column must be covered by an index** — Postgres does not auto-index FKs. A column is "covered" when it is the **leading** column of a composite or unique index. Add a standalone `idx_<table>_<col>` only when nothing else already leads with that column (e.g. `idx_orders_customer_id_created_at` covers the `customer_id` FK, so no separate `idx_orders_customer_id` is needed; a lone `shipping_address_id` FK does need its own index).
- **Composite index order = equality columns first, then the range/sort column** (often `created_at DESC`). See `idx_orders_customer_id_created_at`.
- **Partial index** when queries only ever hit a subset: `CREATE INDEX idx_products_stock ON products (stock) WHERE stock <= low_stock_threshold;`.
- No `SELECT *` in code means indexes should cover real column lists, not guesses.

## Constraints & defaults

- **`NOT NULL` by default.** Drop it only when absence is meaningful (event timestamps, optional `notes`).
- **No defaults on critical values** — price, money, stock semantics. A silent default hides missing data. `NOW()` on timestamps and `TRUE`/`FALSE` on flags are fine.
- **Name every constraint** (`fk_`, `uq_`, `chk_`). Inline unnamed constraints get random Postgres names that are impossible to drop cleanly later.
- **FK delete behavior is explicit**: `ON DELETE RESTRICT` (block), `ON DELETE CASCADE` (remove children). Choose deliberately.
- **Cross-row / multi-table invariants** (e.g. "component must not be a bundle") cannot be a column `CHECK` — enforce them in the service layer and note that in the file's doc comment.

## ALTER migrations

- Add columns non-nullable only with a safe `DEFAULT` or a backfill; otherwise add nullable, backfill, then `SET NOT NULL` in a later step.
- `down()` must reverse every `up()` action in reverse order (drop index → drop constraint → drop/restore column). Use `IF EXISTS` / `IF NOT EXISTS` so rollback is idempotent.
- Note in `down()` when a reversal is only safe under a precondition (e.g. restoring `NOT NULL` requires no offending rows).

## Exclusion constraints — enforcing non-overlap at the DB

When two rows must not overlap in time **for the same owner** (the headline Care rule: a doctor can never have two overlapping consultations), do not check it in the service — check it in the database. An app-level "is this slot free?" read-then-insert races: two concurrent bookings both read "free" and both insert. A Postgres **exclusion constraint** makes the overlap physically impossible.

```ts
export async function up(knex: Knex): Promise<void> {
    // GiST over a range needs btree_gist to also index the scalar equality column (doctor_id).
    await knex.raw(`CREATE EXTENSION IF NOT EXISTS btree_gist;`);

    await knex.raw(`
        CREATE TABLE consultations (
            id BIGSERIAL PRIMARY KEY,
            public_id UUID NOT NULL DEFAULT gen_random_uuid(),
            doctor_id BIGINT NOT NULL,
            patient_id BIGINT NOT NULL,
            starts_at TIMESTAMPTZ NOT NULL,
            ends_at TIMESTAMPTZ NOT NULL,
            status VARCHAR(20) NOT NULL CHECK (status IN ('booked','waiting','in_progress','completed','cancelled','no_show')),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

            CONSTRAINT fk_consultations_doctor_id FOREIGN KEY (doctor_id) REFERENCES doctor_profiles(id) ON DELETE RESTRICT,
            CONSTRAINT chk_consultations_time CHECK (ends_at > starts_at),
            CONSTRAINT uq_consultations_public_id UNIQUE (public_id)
        );
    `);

    // A doctor can never hold two live consultations that overlap in time.
    // Only 'active' lifecycle states block a slot — cancelled/no_show must NOT reserve time,
    // so the constraint is filtered with a WHERE clause (a partial exclusion constraint).
    await knex.raw(`
        ALTER TABLE consultations
          ADD CONSTRAINT excl_consultations_no_overlap
          EXCLUDE USING gist (
            doctor_id WITH =,
            tstzrange(starts_at, ends_at) WITH &&
          )
          WHERE (status IN ('booked','waiting','in_progress','completed'));
    `);

    // list a doctor's day/week and drive slot computation (equality col, then range).
    await knex.raw(`CREATE INDEX idx_consultations_doctor_id_starts_at ON consultations (doctor_id, starts_at);`);
}

export async function down(knex: Knex): Promise<void> {
    await knex.raw(`DROP TABLE IF EXISTS consultations CASCADE;`);
}
```

Rules:
- `CREATE EXTENSION IF NOT EXISTS btree_gist;` in the same migration that first needs it.
- Name it `excl_<table>_<what>`. Use `tstzrange(starts_at, ends_at)` (half-open `[)`) so back-to-back slots (10:00–10:30 then 10:30–11:00) do **not** collide.
- **Filter with `WHERE`** so terminal states (`cancelled`, `no_show`) release the time — otherwise a cancellation would keep blocking the slot.
- The service still runs its own pre-check for a friendly error, but the constraint is the source of truth: catch the unique/exclusion violation and map it to a `409 SlotTaken` `AppError`.

## Soft delete

- Add `deleted_at TIMESTAMPTZ` (nullable, no default) to profiles and records. "Deleting" sets `deleted_at = NOW()`; every read filters `WHERE deleted_at IS NULL`.
- Uniqueness must ignore deleted rows — use a **partial unique index**:
  ```sql
  CREATE UNIQUE INDEX uq_doctor_specialties_doctor_specialty
    ON doctor_specialties (doctor_id, specialty_id) WHERE deleted_at IS NULL;
  ```
- Never write a migration that hard-deletes rows the product soft-deletes. Hard delete is never exposed.

## Common mistakes

| Mistake | Fix |
|---|---|
| `knex.schema.createTable(...)` | Use `knex.raw` with SQL. |
| `DECIMAL`/`FLOAT` for money | `INT` minor units + `currency VARCHAR(3)`. |
| UUID as primary key | int8 `id` PK + `public_id UUID` for external use. |
| FK column with no index | Add `idx_<table>_<col>`. |
| Unnamed constraint | Name it (`fk_`/`uq_`/`chk_`). |
| Native Postgres `ENUM` type | `VARCHAR ... CHECK (col IN (...))` matching `enums.ts`. |
| `SELECT *`-friendly wide index guesses | Index only real query paths; comment each. |
| Empty or `throw`-ing `down()` | Write a real reversal. |
| Editing an already-run migration | Write a new migration instead. |
| Default on price/stock | No default on critical columns. |
| Bare `TIMESTAMP` | `TIMESTAMPTZ` — the platform is multi-timezone. |
| App-level "is the slot free?" overlap check | DB **exclusion constraint** (`btree_gist`, `tstzrange … WITH &&`), filtered to active states. |
| Hard `DELETE` of a profile/record | Soft-delete (`deleted_at`) + partial unique indexes. |
| Full unique index that collides with soft-deleted rows | Partial unique index `WHERE deleted_at IS NULL`. |
