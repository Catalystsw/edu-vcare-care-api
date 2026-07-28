import type {Knex} from 'knex';

/**
 * `doctor_profiles` — a doctor's credential profile and verification lifecycle inside Care
 * (docs/doctors/spec.md §2.1; CLAUDE.md §7, write-migration skill). Onboarding half (US1):
 * a user applies, edits their own profile, and uploads verification documents; the
 * verification_status lifecycle is admin-driven (US2).
 *
 * Cross-service references, not FKs: `user_id` is an Identity user id — Care never reads or
 * FKs into Identity's database (CLAUDE.md §1). External addressing is by `public_id` (UUID);
 * numeric `id` is internal only (PRD #8).
 *
 * Critical columns carry NO default (CLAUDE.md §7): the service sets `verification_status`
 * ('pending') and `is_accepting_patients' (false) explicitly on apply. `created_at`/`updated_at`
 * default to NOW() as server-authoritative timestamps. Money is INT minor units, never DECIMAL.
 * Soft-delete via `deleted_at`; a partial unique index enforces one ACTIVE profile per user.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE doctor_profiles (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        user_id BIGINT NOT NULL,
        headline VARCHAR(160) NOT NULL,
        bio TEXT,
        years_experience INT NOT NULL,
        languages TEXT[] NOT NULL,
        consultation_fee INT NOT NULL,
        currency VARCHAR(3) NOT NULL,
        default_slot_minutes INT NOT NULL,
        timezone VARCHAR(64) NOT NULL,
        verification_status VARCHAR(16) NOT NULL,
        is_accepting_patients BOOLEAN NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deleted_at TIMESTAMPTZ,
        CONSTRAINT chk_doctor_profiles_years_experience CHECK (years_experience >= 0),
        CONSTRAINT chk_doctor_profiles_consultation_fee CHECK (consultation_fee >= 0),
        CONSTRAINT chk_doctor_profiles_default_slot_minutes CHECK (default_slot_minutes > 0),
        CONSTRAINT chk_doctor_profiles_verification_status
            CHECK (verification_status IN ('pending','under_review','verified','rejected','suspended'))
    );
  `);

  // "one ACTIVE profile per user" — the DB is the arbiter of the concurrent-apply race
  // (spec §4.1); a unique-violation on a second apply maps to 409 DoctorProfileExists.
  await knex.raw(
    `CREATE UNIQUE INDEX uq_doctor_profiles_user_id
       ON doctor_profiles (user_id) WHERE deleted_at IS NULL;`,
  );
  // external-id lookup + uniqueness — GET /doctors/me* and US2/US3 public_id addressing.
  await knex.raw(
    `CREATE UNIQUE INDEX uq_doctor_profiles_public_id ON doctor_profiles (public_id);`,
  );
  // US3 discovery eligibility filter on the search hot path — WHERE verification_status='verified'.
  await knex.raw(
    `CREATE INDEX idx_doctor_profiles_verification_status
       ON doctor_profiles (verification_status) WHERE deleted_at IS NULL;`,
  );
  // US3 language search — languages && / @> filters use the GIN array index.
  await knex.raw(
    `CREATE INDEX idx_doctor_profiles_languages_gin ON doctor_profiles USING GIN (languages);`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS doctor_profiles CASCADE;`);
}
