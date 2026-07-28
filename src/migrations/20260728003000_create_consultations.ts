import type {Knex} from 'knex';

/**
 * `consultations` — the booking and its full lifecycle (docs/consultations/spec.md §2; US4). The
 * single most safety-critical table in Care: a doctor can never be double-booked, enforced by the
 * `btree_gist` EXCLUDE constraint (ADR 0002), NOT an app-level check. `TIMESTAMPTZ` UTC throughout;
 * money `INT` minor units. `duration_minutes`/`price_amount`/`currency`/`patient_timezone` are
 * WRITE-ONCE snapshots taken at booking (ADR 0005) so a later type/profile edit never rewrites a
 * past booking's terms. `status` carries NO default (CLAUDE.md §7 — critical column); the service
 * inserts 'booked' explicitly. No soft-delete: the lifecycle terminates in
 * completed/cancelled/no_show (audit-relevant history stays).
 *
 * Requires `btree_gist` + `pgcrypto` (enabled by 20260723000000_enable_extensions.ts, which must
 * precede this migration).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE consultations (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        doctor_id BIGINT NOT NULL,
        patient_id BIGINT NOT NULL,
        type_id BIGINT NOT NULL,
        starts_at TIMESTAMPTZ NOT NULL,
        ends_at TIMESTAMPTZ NOT NULL,
        duration_minutes INT NOT NULL,
        price_amount INT NOT NULL,
        currency VARCHAR(3) NOT NULL,
        status VARCHAR(16) NOT NULL,
        complaint_text TEXT,
        patient_timezone VARCHAR(64) NOT NULL,
        meeting_url TEXT,
        joined_at TIMESTAMPTZ,
        cancel_reason VARCHAR(200),
        cancelled_by BIGINT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT chk_consultations_time_order CHECK (ends_at > starts_at),
        CONSTRAINT chk_consultations_duration_minutes CHECK (duration_minutes > 0),
        CONSTRAINT chk_consultations_price_amount CHECK (price_amount >= 0),
        CONSTRAINT chk_consultations_status CHECK (
            status IN ('booked','waiting','in_progress','completed','cancelled','no_show')
        ),
        CONSTRAINT fk_consultations_doctor_id
            FOREIGN KEY (doctor_id) REFERENCES doctor_profiles (id),
        CONSTRAINT fk_consultations_patient_id
            FOREIGN KEY (patient_id) REFERENCES patient_profiles (id),
        CONSTRAINT fk_consultations_type_id
            FOREIGN KEY (type_id) REFERENCES consultation_types (id)
    );
  `);

  // external-id uniqueness — addressed by GET /consultations/{id} and every PATCH by public id.
  await knex.raw(
    `CREATE UNIQUE INDEX uq_consultations_public_id ON consultations (public_id);`,
  );

  // Covers fk_consultations_doctor_id AND the hot availability read ("this doctor's active
  // bookings in [from, to)" — the slot-computation/discovery seam), the /calendar date-range,
  // and the /waiting-room doctor filter. Equality (doctor_id) then range (starts_at).
  await knex.raw(
    `CREATE INDEX idx_consultations_doctor_id_starts_at ON consultations (doctor_id, starts_at);`,
  );

  // Covers fk_consultations_patient_id AND the "list my consultations as a patient" path (no N+1).
  await knex.raw(
    `CREATE INDEX idx_consultations_patient_id ON consultations (patient_id);`,
  );

  // The care-relationship probe (patients' ConsultationRelationshipPort.hasRelationship): "does
  // this doctor have a consultation with this patient in one of these statuses". Equality on both.
  await knex.raw(
    `CREATE INDEX idx_consultations_doctor_id_patient_id ON consultations (doctor_id, patient_id);`,
  );

  // Covers fk_consultations_type_id for referential-integrity checks.
  await knex.raw(
    `CREATE INDEX idx_consultations_type_id ON consultations (type_id);`,
  );

  // ── The core safety invariant (ADR 0002, CLAUDE.md §7, §13.1) ──────────────────────────────
  // A doctor can never have two OVERLAPPING consultations in an ACTIVE state. The partial WHERE
  // scopes the constraint to active states, so a cancelled/no_show/completed row never blocks a
  // new booking in the same window. A concurrent double-book (or a reschedule into a taken
  // window) raises SQLSTATE 23P01 → the service maps it to 409 SlotUnavailable.
  // ⚠️ The predicate below and the app's ACTIVE_STATUSES set MUST stay in lockstep.
  await knex.raw(`
    ALTER TABLE consultations
      ADD CONSTRAINT excl_consultations_no_overlap
      EXCLUDE USING gist (
        doctor_id WITH =,
        tstzrange(starts_at, ends_at) WITH &&
      )
      WHERE (status IN ('booked','waiting','in_progress'));
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS consultations CASCADE;`);
}
