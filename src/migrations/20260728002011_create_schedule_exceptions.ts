import type {Knex} from 'knex';

/**
 * `schedule_exceptions` — date-specific overrides on the weekly template
 * (docs/schedules/spec.md §2.2; CLAUDE.md §7, write-migration skill). A `day_off` zeroes a day;
 * `custom_hours` replaces that day's window. `date`/`start_time`/`end_time` are wall-clock in the
 * doctor's `timezone`; no TIMESTAMPTZ instants (spec rule 9). No soft-delete — a removed override
 * is simply gone (spec §4 rule 7). External addressing is by `public_id` (DELETE /exceptions/{id}).
 *
 * `chk_schedule_exceptions_shape` makes `type` self-consistent (a column CHECK cannot): the DB is
 * the arbiter of shape — `custom_hours` ⇒ both times present + ordered, `day_off` ⇒ neither. The
 * service validates the same up-front for a friendly 400 (spec §4 rule 4).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE schedule_exceptions (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        doctor_id BIGINT NOT NULL,
        date DATE NOT NULL,
        type VARCHAR(16) NOT NULL,
        start_time TIME,
        end_time TIME,
        reason VARCHAR(200),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT chk_schedule_exceptions_type CHECK (type IN ('day_off','custom_hours')),
        CONSTRAINT chk_schedule_exceptions_shape CHECK (
            (type = 'custom_hours' AND start_time IS NOT NULL AND end_time IS NOT NULL AND end_time > start_time)
         OR (type = 'day_off'      AND start_time IS NULL     AND end_time IS NULL)
        ),
        CONSTRAINT fk_schedule_exceptions_doctor_id
            FOREIGN KEY (doctor_id) REFERENCES doctor_profiles (id) ON DELETE CASCADE
    );
  `);

  // Covers the FK and the availability window read ("this doctor's exceptions in [from, to)",
  // equality then range) plus the owner's paginated list ordered by date.
  await knex.raw(
    `CREATE INDEX idx_schedule_exceptions_doctor_id_date ON schedule_exceptions (doctor_id, date);`,
  );

  // external-id uniqueness — addressed by DELETE /exceptions/{id} (spec §2.2, OQ #1).
  await knex.raw(
    `CREATE UNIQUE INDEX uq_schedule_exceptions_public_id ON schedule_exceptions (public_id);`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS schedule_exceptions CASCADE;`);
}
