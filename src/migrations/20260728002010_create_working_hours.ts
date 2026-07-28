import type {Knex} from 'knex';

/**
 * `working_hours` — a doctor's recurring weekly availability template
 * (docs/schedules/spec.md §2.1; CLAUDE.md §7, write-migration skill). Wall-clock TIME values
 * interpreted in the doctor's `timezone` (authoritative on `doctor_profiles`); no TIMESTAMPTZ
 * instants live here (spec rule 9). Multiple rows per weekday are permitted (split shifts).
 *
 * `doctor_id` is a real in-database FK to `doctor_profiles(id)` (same service). Critical columns
 * (`weekday`, `start_time`, `end_time`) carry NO default — the service supplies them. Weekday
 * range and time order are DB invariants (CHECKs); the service maps a violation to 400. There is
 * deliberately NO overlap-exclusion constraint — intra-weekday overlap is an app-level validation
 * (spec §4 rule 3). External addressing is by `public_id` (UUID); numeric `id` is internal (PRD #8).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE working_hours (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        doctor_id BIGINT NOT NULL,
        weekday SMALLINT NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT chk_working_hours_weekday CHECK (weekday BETWEEN 0 AND 6),
        CONSTRAINT chk_working_hours_time_order CHECK (end_time > start_time),
        CONSTRAINT fk_working_hours_doctor_id
            FOREIGN KEY (doctor_id) REFERENCES doctor_profiles (id) ON DELETE CASCADE
    );
  `);

  // Covers the FK (Postgres does not auto-index FKs) and the availability read "this doctor's
  // hours for weekday N" (equality, equality); the slot builder scans a doctor's whole week.
  await knex.raw(
    `CREATE INDEX idx_working_hours_doctor_id_weekday ON working_hours (doctor_id, weekday);`,
  );

  // external-id uniqueness — WorkingHour.id is surfaced as the public_id (spec §2.1, OQ #1).
  await knex.raw(`CREATE UNIQUE INDEX uq_working_hours_public_id ON working_hours (public_id);`);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS working_hours CASCADE;`);
}
