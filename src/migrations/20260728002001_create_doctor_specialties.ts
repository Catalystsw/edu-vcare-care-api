import type {Knex} from 'knex';

/**
 * `doctor_specialties` — the join binding a doctor to the specialties they practice
 * (docs/specialties/spec.md §2.2; CLAUDE.md §4/§7, write-migration skill). The specialties module
 * owns this schema + the read helpers and the one-primary invariant; the DOCTORS module owns the
 * write path (assigning specialties on apply / profile edit).
 *
 * Ordering: timestamped AFTER both `create_specialties` and the doctors module's
 * `create_doctor_profiles` — both FK targets must already exist (spec §2.2).
 *
 * No `public_id` (internal, never externally addressed) and no soft-delete (membership is added /
 * removed outright). `is_primary` carries NO default — the writer sets it explicitly (CLAUDE.md §7).
 * "One primary specialty per doctor" is a DB invariant (partial unique index), never an app check
 * (spec §1, §4 rule 3): a second primary insert/update raises 23505.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE doctor_specialties (
        id BIGSERIAL PRIMARY KEY,
        doctor_id BIGINT NOT NULL,
        specialty_id BIGINT NOT NULL,
        is_primary BOOLEAN NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT fk_doctor_specialties_doctor_id
            FOREIGN KEY (doctor_id) REFERENCES doctor_profiles (id) ON DELETE CASCADE,
        CONSTRAINT fk_doctor_specialties_specialty_id
            FOREIGN KEY (specialty_id) REFERENCES specialties (id) ON DELETE RESTRICT
    );
  `);

  // A doctor holds a given specialty at most once. The leading `doctor_id` also covers the
  // doctor FK (Postgres does not auto-index FKs) and backs "specialties for a doctor" reads.
  await knex.raw(
    `CREATE UNIQUE INDEX uq_doctor_specialties_doctor_id_specialty_id
       ON doctor_specialties (doctor_id, specialty_id);`,
  );

  // DB INVARIANT — at most one primary specialty per doctor (spec §1, §4 rule 3). A second
  // primary row raises 23505, surfaced by the doctors module as a conflict; never an app check.
  await knex.raw(
    `CREATE UNIQUE INDEX uq_doctor_specialties_one_primary
       ON doctor_specialties (doctor_id) WHERE is_primary;`,
  );

  // SEARCH HOT PATH — "doctors in specialty X" (discovery US3 join / filter); also covers the
  // specialty FK.
  await knex.raw(
    `CREATE INDEX idx_doctor_specialties_specialty_id ON doctor_specialties (specialty_id);`,
  );

  // "specialties for a doctor" (per data-model). Largely redundant with the leading column of
  // uq_doctor_specialties_doctor_id_specialty_id; kept to mirror the data-model (spec §8 Q2).
  await knex.raw(
    `CREATE INDEX idx_doctor_specialties_doctor_id ON doctor_specialties (doctor_id);`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS doctor_specialties CASCADE;`);
}
