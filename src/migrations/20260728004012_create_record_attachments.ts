import type {Knex} from 'knex';

/**
 * `record_attachments` — signed-URL clinical files for a medical record (docs/records/spec.md §2.3;
 * ADR 0006). `file_url` is the object-storage KEY (never a raw/public URL); it is served ONLY as a
 * short-lived presigned GET minted per request for the owner/assigned-doctor. Soft-delete only
 * (`deleted_at`) — sensitive clinical files are never hard-deleted. `TIMESTAMPTZ` UTC.
 *
 * `file_url`/`file_type` carry no default (the service supplies the validated, namespaced key).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE record_attachments (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        record_id BIGINT NOT NULL,
        file_url TEXT NOT NULL,
        file_type VARCHAR(60) NOT NULL,
        description VARCHAR(200),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deleted_at TIMESTAMPTZ,
        CONSTRAINT fk_record_attachments_record_id
            FOREIGN KEY (record_id) REFERENCES medical_records (id)
    );
  `);

  // Covers fk_record_attachments_record_id AND the "list attachments for a record" read embedded
  // in GET /records/{id} (no N+1). Partial: reads filter deleted_at IS NULL.
  await knex.raw(`
    CREATE INDEX idx_record_attachments_record_id
      ON record_attachments (record_id) WHERE deleted_at IS NULL;
  `);

  // external-id uniqueness — the {aid} path param on DELETE /records/{id}/attachments/{aid}.
  await knex.raw(
    `CREATE UNIQUE INDEX uq_record_attachments_public_id ON record_attachments (public_id);`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS record_attachments CASCADE;`);
}
