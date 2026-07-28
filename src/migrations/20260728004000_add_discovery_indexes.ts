import type {Knex} from 'knex';

/**
 * Discovery search — keyset-sort indexes on `doctor_profiles` (docs/doctors-discovery/spec.md
 * §2, §4.3; CLAUDE.md §7, §16, §17, write-migration skill). Append-only.
 *
 * The search hot path (`GET /doctors`, budget < 400 ms) is a keyset scan over one of three
 * allow-listed sort columns — `created_at` (default), `consultation_fee`, `years_experience` —
 * ALWAYS under the eligibility predicate
 * `verification_status='verified' AND is_accepting_patients AND deleted_at IS NULL`.
 *
 * US1 declared only `idx_doctor_profiles_verification_status (verification_status) WHERE
 * deleted_at IS NULL` (equality gate) and the languages GIN. Sorting by `consultation_fee` /
 * `years_experience` (and keyset-paginating over `created_at`) under that gate would otherwise
 * fall back to a sort of every eligible row. These PARTIAL composite indexes make each keyset
 * sort index-backed and injection-safe (the allow-list maps to a fixed column identifier):
 * the leading sort column serves the ORDER BY + range, the trailing `id` is the stable tiebreak,
 * and the partial WHERE matches the eligibility gate so only discoverable doctors are indexed.
 */
export async function up(knex: Knex): Promise<void> {
  // GET /doctors sortBy=created_at (default) — keyset (created_at, id) over eligible doctors.
  await knex.raw(`
    CREATE INDEX idx_doctor_profiles_discovery_created_at
      ON doctor_profiles (created_at, id)
      WHERE verification_status = 'verified'
        AND is_accepting_patients = true
        AND deleted_at IS NULL;
  `);

  // GET /doctors sortBy=consultation_fee — keyset (consultation_fee, id) over eligible doctors;
  // also backs the minFee/maxFee range narrowing on the same scan.
  await knex.raw(`
    CREATE INDEX idx_doctor_profiles_discovery_consultation_fee
      ON doctor_profiles (consultation_fee, id)
      WHERE verification_status = 'verified'
        AND is_accepting_patients = true
        AND deleted_at IS NULL;
  `);

  // GET /doctors sortBy=years_experience — keyset (years_experience, id) over eligible doctors.
  await knex.raw(`
    CREATE INDEX idx_doctor_profiles_discovery_years_experience
      ON doctor_profiles (years_experience, id)
      WHERE verification_status = 'verified'
        AND is_accepting_patients = true
        AND deleted_at IS NULL;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP INDEX IF EXISTS idx_doctor_profiles_discovery_created_at;`);
  await knex.raw(`DROP INDEX IF EXISTS idx_doctor_profiles_discovery_consultation_fee;`);
  await knex.raw(`DROP INDEX IF EXISTS idx_doctor_profiles_discovery_years_experience;`);
}
