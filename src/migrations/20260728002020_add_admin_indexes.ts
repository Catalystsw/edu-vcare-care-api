import type {Knex} from 'knex';

/**
 * Admin application-list supporting indexes (docs/admin/spec.md §2; CLAUDE.md §7, write-migration
 * skill). The `admin` module owns NO tables — its only schema contribution is two covering indexes
 * on `doctor_profiles` that serve the admin desk's filter-plus-keyset query path.
 *
 * Each index comments the exact query path it serves. Composite order = equality column first,
 * then the range/sort columns (created_at DESC, id DESC keyset). Both are partial
 * `WHERE deleted_at IS NULL` — the admin list only ever scans live applications (soft-delete rule).
 *
 * The US1 `idx_doctor_profiles_verification_status (verification_status) WHERE deleted_at IS NULL`
 * remains for the US3 search-eligibility filter; the composite below supersedes it for the admin
 * list's filter-plus-sort. Append-only with a real down().
 */
export async function up(knex: Knex): Promise<void> {
  // GET /admin/applications?status= — equality on verification_status, then the keyset order
  // (created_at DESC, id DESC). The common desk path.
  await knex.raw(
    `CREATE INDEX idx_doctor_profiles_status_created_id
       ON doctor_profiles (verification_status, created_at DESC, id DESC)
       WHERE deleted_at IS NULL;`,
  );

  // GET /admin/applications (no status filter) — the keyset scan over all live applications
  // ordered (created_at DESC, id DESC).
  await knex.raw(
    `CREATE INDEX idx_doctor_profiles_created_id
       ON doctor_profiles (created_at DESC, id DESC)
       WHERE deleted_at IS NULL;`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP INDEX IF EXISTS idx_doctor_profiles_created_id;`);
  await knex.raw(`DROP INDEX IF EXISTS idx_doctor_profiles_status_created_id;`);
}
