import type {Knex} from 'knex';

/**
 * `patient_profiles` — the patient-side profile inside Care (docs/patients/spec.md §2.1;
 * CLAUDE.md §7, write-migration skill). Created LAZILY on the first `PATCH /patients/me`
 * (or first booking, owned by consultations): no row exists until first use (PRD #3).
 *
 * Cross-service reference, not an FK: `user_id` is an Identity user id — Care never reads or
 * FKs into Identity's database (CLAUDE.md §1). External addressing is by `public_id` (UUID);
 * numeric `id` is internal only (PRD #8).
 *
 * Critical column carries NO default (CLAUDE.md §7): `timezone` is supplied explicitly by the
 * service on create (from the request body or a JWT tz claim); a create without a valid IANA
 * zone is rejected in the service (spec §4 rule 2). `created_at`/`updated_at` default to NOW()
 * as server-authoritative timestamps. Soft-delete via `deleted_at`; a partial unique index
 * enforces one ACTIVE profile per user (the DB is the arbiter of the concurrent lazy-create
 * race — spec §4 rule 3). The demographic/medical-context columns are all nullable because
 * their absence is meaningful (an optional, progressively-filled profile).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE patient_profiles (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        user_id BIGINT NOT NULL,
        date_of_birth DATE,
        gender VARCHAR(20),
        blood_type VARCHAR(3),
        allergies TEXT,
        chronic_conditions TEXT,
        timezone VARCHAR(64) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deleted_at TIMESTAMPTZ
    );
  `);

  // "one ACTIVE profile per user" — the DB is the arbiter of the concurrent lazy-create race
  // (spec §4 rule 3); a unique-violation from a second concurrent create is caught in the
  // service and resolved by re-reading the now-existing row. Also covers the by-user_id lookup
  // on the GET/PATCH /patients/me hot path (equality on user_id).
  await knex.raw(
    `CREATE UNIQUE INDEX uq_patient_profiles_user_id
       ON patient_profiles (user_id) WHERE deleted_at IS NULL;`,
  );
  // external-id lookup + uniqueness — GET /patients/{id} and GET /patients/{id}/records
  // resolve the target profile by public_id (equality).
  await knex.raw(
    `CREATE UNIQUE INDEX uq_patient_profiles_public_id ON patient_profiles (public_id);`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS patient_profiles CASCADE;`);
}
