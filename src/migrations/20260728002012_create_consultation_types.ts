import type {Knex} from 'knex';

/**
 * `consultation_types` — a doctor's named offerings; duration (the slot slice size) and price
 * live here, not globally (docs/schedules/spec.md §2.3; CLAUDE.md §7/§13.4, write-migration skill).
 * `price` is INT minor units (never DECIMAL); `currency` is sourced from the profile, not stored
 * here. Soft-delete (`deleted_at`) retires a type without breaking `consultations.type_id` (spec
 * OQ #3); Phase 1 exposes no DELETE endpoint, so nothing sets it yet.
 *
 * `doctor_id` is a real in-database FK to `doctor_profiles(id)`. Critical columns
 * (`name`, `duration_minutes`, `price`) carry NO default. `duration_minutes > 0` and `price >= 0`
 * are DB invariants; the service maps a violation to 400. External addressing is by `public_id`.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE consultation_types (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        doctor_id BIGINT NOT NULL,
        name VARCHAR(120) NOT NULL,
        duration_minutes INT NOT NULL,
        price INT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deleted_at TIMESTAMPTZ,
        CONSTRAINT chk_consultation_types_duration CHECK (duration_minutes > 0),
        CONSTRAINT chk_consultation_types_price CHECK (price >= 0),
        CONSTRAINT fk_consultation_types_doctor_id
            FOREIGN KEY (doctor_id) REFERENCES doctor_profiles (id) ON DELETE CASCADE
    );
  `);

  // Covers the FK and the owner's "list my active types" read (and the booking type-picker);
  // partial on the soft-delete predicate so retired types drop out of the hot path.
  await knex.raw(
    `CREATE INDEX idx_consultation_types_doctor_id
       ON consultation_types (doctor_id) WHERE deleted_at IS NULL;`,
  );

  // external-id uniqueness — addressed by PATCH /consultation-types/{id} (spec §2.3).
  await knex.raw(
    `CREATE UNIQUE INDEX uq_consultation_types_public_id ON consultation_types (public_id);`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS consultation_types CASCADE;`);
}
