import type {Knex} from 'knex';

/**
 * `specialties` — the global, admin-curated catalog of medical specialties (docs/specialties/spec.md
 * §2.1; CLAUDE.md §4/§7, write-migration skill). A small, mostly-read reference table: rows are
 * created and edited, never lifecycled — so NO soft-delete and NO `is_active` (neither the contract's
 * `Specialty` schema nor the data-model carries them).
 *
 * External addressing is by `public_id` (UUID); the numeric `id` is internal only (PRD decision #8).
 * `slug` is the stable public handle used by discovery (`GET /doctors?specialty=<slug>`): unique and
 * immutable after creation (the contract's `SpecialtyUpdate` omits it; the PATCH DTO has no `slug`).
 *
 * Deliberate defaults (CLAUDE.md §7): `public_id DEFAULT gen_random_uuid()` (pgcrypto, enabled by the
 * first migration) and the server-authoritative `created_at`/`updated_at` timestamps. `name`/`slug`
 * carry NO default — the writer supplies them explicitly.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE specialties (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        name VARCHAR(120) NOT NULL,
        slug VARCHAR(140) NOT NULL,
        description TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Enforces slug uniqueness AND resolves slug → id for discovery `GET /doctors?specialty=<slug>`
  // (spec §2.1). The DB is the arbiter of the concurrent-insert race — a unique-violation (23505)
  // maps to 409 SpecialtySlugTaken in the service (spec §4 rule 1).
  await knex.raw(`CREATE UNIQUE INDEX uq_specialties_slug ON specialties (slug);`);

  // External addressing — PATCH /specialties/{id} resolves by public_id (decision #8); also
  // guarantees public_id uniqueness.
  await knex.raw(`CREATE UNIQUE INDEX uq_specialties_public_id ON specialties (public_id);`);

  // Default list ordering + keyset cursor for GET /specialties?sortBy=created_at (spec §2.1, §3.1).
  await knex.raw(`CREATE INDEX idx_specialties_created_at ON specialties (created_at);`);

  // Alphabetical catalog browse — GET /specialties?sortBy=name (allow-listed sort, spec §4 rule 6).
  await knex.raw(`CREATE INDEX idx_specialties_name ON specialties (name);`);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS specialties CASCADE;`);
}
