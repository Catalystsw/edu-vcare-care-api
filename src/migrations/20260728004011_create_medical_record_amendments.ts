import type {Knex} from 'knex';

/**
 * `medical_record_amendments` — APPEND-ONLY corrections to a frozen record (docs/records/spec.md
 * §2.2; ADR 0004). At >= 24h a record's clinical fields freeze; a correction is a new immutable,
 * attributed row here that preserves the prior clinical text. There is deliberately NO
 * `updated_at` and NO `deleted_at` — no service or SQL path ever updates or deletes an amendment
 * (INSERT + SELECT only). `created_at` is the sole timestamp.
 *
 * `amended_by` is the Identity `user_id` of the assigned doctor — a reference, NEVER an FK to
 * Identity (Care never FKs across services). `amendment_reason` is REQUIRED (why the correction was
 * made). The clinical columns snapshot only the fields that changed (NULL where unchanged).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE medical_record_amendments (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        record_id BIGINT NOT NULL,
        amended_by BIGINT NOT NULL,
        amendment_reason VARCHAR(500) NOT NULL,
        chief_complaint TEXT,
        examination_notes TEXT,
        diagnosis_text TEXT,
        diagnosis_code VARCHAR(16),
        treatment_plan TEXT,
        follow_up_in_days INT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT chk_medical_record_amendments_follow_up_in_days
            CHECK (follow_up_in_days IS NULL OR follow_up_in_days >= 0),
        CONSTRAINT fk_medical_record_amendments_record_id
            FOREIGN KEY (record_id) REFERENCES medical_records (id)
    );
  `);

  // Covers fk_medical_record_amendments_record_id AND serves GET /records/{id}/amendments
  // (one record's history, newest-first via ORDER BY created_at DESC). Equality (record_id) then
  // range/sort (created_at).
  await knex.raw(`
    CREATE INDEX idx_medical_record_amendments_record_id
      ON medical_record_amendments (record_id, created_at);
  `);

  // external-id uniqueness.
  await knex.raw(
    `CREATE UNIQUE INDEX uq_medical_record_amendments_public_id ON medical_record_amendments (public_id);`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS medical_record_amendments CASCADE;`);
}
