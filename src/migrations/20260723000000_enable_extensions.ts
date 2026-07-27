import type {Knex} from 'knex';

/**
 * Enable the Postgres extensions the Care schema depends on.
 *  - pgcrypto  → gen_random_uuid() for public-facing UUID columns.
 *  - btree_gist → equality operator classes inside GiST, required by the
 *    consultation overlap EXCLUDE constraint (a doctor can never be
 *    double-booked; CLAUDE.md §7, ADR 0002). Must exist before any migration
 *    that creates that exclusion constraint.
 *
 * First migration in the append-only history; safe to re-run (IF NOT EXISTS).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`CREATE EXTENSION IF NOT EXISTS pgcrypto;`);
  await knex.raw(`CREATE EXTENSION IF NOT EXISTS btree_gist;`);
}

export async function down(knex: Knex): Promise<void> {
  // Drop in reverse order. Guarded so rollback never fails if another object
  // still depends on them in a shared database.
  await knex.raw(`DROP EXTENSION IF EXISTS btree_gist;`);
  await knex.raw(`DROP EXTENSION IF EXISTS pgcrypto;`);
}
