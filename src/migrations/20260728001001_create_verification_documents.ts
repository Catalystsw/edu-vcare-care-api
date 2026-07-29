import type {Knex} from 'knex';

/**
 * `verification_documents` — the credential files a doctor uploads for verification
 * (docs/doctors/spec.md §2.2; CLAUDE.md §7, write-migration skill; ADR 0006). Only the
 * object-storage KEY is stored in `file_url`; the raw file never transits a response or a log
 * and is served exclusively as a short-lived presigned GET (spec §4.6, §6).
 *
 * `doctor_id` FKs into doctor_profiles (a Care-owned table) with a named constraint and a
 * covering index (Postgres does not auto-index FKs — CLAUDE.md §7). `reviewed_by` is an
 * Identity admin user id (a cross-service reference, NOT an FK) populated in US2. Critical
 * columns (`type`, `status`) carry no default — the service records `status='pending'`
 * explicitly. Soft-delete: sensitive credential files are never hard-deleted.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE verification_documents (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        doctor_id BIGINT NOT NULL,
        type VARCHAR(16) NOT NULL,
        file_url TEXT NOT NULL,
        status VARCHAR(16) NOT NULL,
        reviewed_by BIGINT,
        review_note TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deleted_at TIMESTAMPTZ,
        CONSTRAINT fk_verification_documents_doctor_id
            FOREIGN KEY (doctor_id) REFERENCES doctor_profiles (id),
        CONSTRAINT chk_verification_documents_type CHECK (type IN ('license','id','degree')),
        CONSTRAINT chk_verification_documents_status CHECK (status IN ('pending','approved','rejected'))
    );
  `);

  // Covers the FK and the "list a doctor's documents for the application view" path
  // (spec §4.6 — no N+1): GET /doctors/me/application WHERE doctor_id=? AND deleted_at IS NULL.
  await knex.raw(
    `CREATE INDEX idx_verification_documents_doctor_id
       ON verification_documents (doctor_id) WHERE deleted_at IS NULL;`,
  );
  // external-id lookup + uniqueness (US2 review addresses a document by public_id).
  await knex.raw(
    `CREATE UNIQUE INDEX uq_verification_documents_public_id
       ON verification_documents (public_id);`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS verification_documents CASCADE;`);
}
