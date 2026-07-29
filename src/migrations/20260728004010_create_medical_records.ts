import type {Knex} from 'knex';

/**
 * `medical_records` — the clinical record produced by a COMPLETED consultation (docs/records/spec.md
 * §2.1; US5). One row per completed consultation, enforced by the PARTIAL UNIQUE index
 * `uq_medical_records_consultation_id WHERE deleted_at IS NULL` — the DB is the arbiter of the
 * concurrent-create race (a 23505 there maps to 409 MedicalRecordExists in the service). The
 * completed-status precondition is enforced in the service (it needs the consultation lifecycle),
 * NOT at the DB. `TIMESTAMPTZ` UTC throughout; `created_at` anchors the 24h edit window (ADR 0004).
 * Soft-delete only (`deleted_at`) — a clinical-legal document is never hard-deleted.
 *
 * Clinical TEXT columns carry NO default and are NULLable (a record may be created before every
 * field is filled). `is_amended` is a derived convenience flag with a deliberate `DEFAULT false`
 * (the amendments table is the source of truth — CLAUDE.md §7 exception). All FK/id columns carry
 * no default; the service supplies consultation_id/patient_id/doctor_id explicitly.
 *
 * References `consultations`/`patient_profiles`/`doctor_profiles` which ship earlier (US1/US4).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE medical_records (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        consultation_id BIGINT NOT NULL,
        patient_id BIGINT NOT NULL,
        doctor_id BIGINT NOT NULL,
        chief_complaint TEXT,
        examination_notes TEXT,
        diagnosis_text TEXT,
        diagnosis_code VARCHAR(16),
        treatment_plan TEXT,
        follow_up_in_days INT,
        is_amended BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deleted_at TIMESTAMPTZ,
        CONSTRAINT chk_medical_records_follow_up_in_days
            CHECK (follow_up_in_days IS NULL OR follow_up_in_days >= 0),
        CONSTRAINT fk_medical_records_consultation_id
            FOREIGN KEY (consultation_id) REFERENCES consultations (id),
        CONSTRAINT fk_medical_records_patient_id
            FOREIGN KEY (patient_id) REFERENCES patient_profiles (id),
        CONSTRAINT fk_medical_records_doctor_id
            FOREIGN KEY (doctor_id) REFERENCES doctor_profiles (id)
    );
  `);

  // ONE record per consultation — the DB arbitrates the concurrent-create race. Partial so a
  // soft-deleted record does not block a (hypothetical) re-create. Serves the advisory existence
  // check on POST /consultations/{id}/record.
  await knex.raw(`
    CREATE UNIQUE INDEX uq_medical_records_consultation_id
      ON medical_records (consultation_id) WHERE deleted_at IS NULL;
  `);

  // external-id uniqueness — addressed by GET/PATCH /records/{id} and every attachment sub-route.
  await knex.raw(
    `CREATE UNIQUE INDEX uq_medical_records_public_id ON medical_records (public_id);`,
  );

  // Covers fk_medical_records_patient_id AND the GET /patients/{id}/records history read
  // (patient-owned list, keyset over created_at) — no N+1. Partial: reads filter deleted_at IS NULL.
  await knex.raw(`
    CREATE INDEX idx_medical_records_patient_id
      ON medical_records (patient_id) WHERE deleted_at IS NULL;
  `);

  // Covers fk_medical_records_doctor_id AND the assigned-doctor's scoped record reads
  // (ownership finder joins on doctor_id). Partial: live rows only.
  await knex.raw(`
    CREATE INDEX idx_medical_records_doctor_id
      ON medical_records (doctor_id) WHERE deleted_at IS NULL;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS medical_records CASCADE;`);
}
