import type {Knex} from 'knex';

/**
 * `help_articles` — the admin-curated help/FAQ library (US5, spec docs/help/spec.md §2;
 * CLAUDE.md §4/§7). An INDEPENDENT module: no foreign keys, no clinical data, no PII —
 * public marketing/how-to content segmented by `audience` and `category`.
 *
 * Soft-delete only (CLAUDE.md §13 rule 22 — hard delete never exposed): `DELETE` sets
 * `deleted_at`; the row is retained and dropped from every read path via the partial
 * indexes below (all scoped `WHERE deleted_at IS NULL`). External addressing is by
 * `public_id` (UUID); the numeric `id` is internal only (spec §1, decision #8).
 *
 * Deliberate defaults (CLAUDE.md §7): `public_id DEFAULT gen_random_uuid()` (pgcrypto,
 * enabled by the first migration) and the server-authoritative `created_at`/`updated_at`
 * timestamps. `is_published` carries NO default — the writer sets it explicitly (the
 * create DTO defaults it to false at the application layer, spec §2.1/§4.3).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE help_articles (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        title VARCHAR(200) NOT NULL,
        body TEXT NOT NULL,
        category VARCHAR(80) NOT NULL,
        audience VARCHAR(16) NOT NULL,
        is_published BOOLEAN NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deleted_at TIMESTAMPTZ,
        CONSTRAINT chk_help_articles_audience CHECK (audience IN ('patient', 'doctor'))
    );
  `);

  // External addressing — GET/PATCH/DELETE /help-articles/{id} resolve by public_id;
  // enforces uniqueness among LIVE rows only (a soft-deleted id never blocks a new one).
  await knex.raw(
    `CREATE UNIQUE INDEX uq_help_articles_public_id ON help_articles (public_id) WHERE deleted_at IS NULL;`,
  );

  // Public list hot path — GET /help-articles?audience=&category= (equality filters),
  // scoped to the published/live set the public surface can ever see.
  await knex.raw(
    `CREATE INDEX idx_help_articles_audience_category ON help_articles (audience, category)
       WHERE is_published = true AND deleted_at IS NULL;`,
  );

  // Default ordering + keyset cursor for the unfiltered published list
  // (GET /help-articles sorted by created_at) — partial to the published/live set.
  await knex.raw(
    `CREATE INDEX idx_help_articles_created_at ON help_articles (created_at)
       WHERE is_published = true AND deleted_at IS NULL;`,
  );

  // Backs sortBy=title from the allow-list (index-backed alphabetical browse) — partial
  // to the published/live set.
  await knex.raw(
    `CREATE INDEX idx_help_articles_title ON help_articles (title)
       WHERE is_published = true AND deleted_at IS NULL;`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS help_articles CASCADE;`);
}
