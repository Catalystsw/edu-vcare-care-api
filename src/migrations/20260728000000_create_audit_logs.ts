import type {Knex} from 'knex';

/**
 * `audit_logs` — the immutable, append-only trail of privileged/clinical actions in Care
 * (spec docs/audit/spec.md §2; CLAUDE.md §13/§15). There is NO update or delete path:
 * corrections are new rows, never edits — hence no `updated_at` and no `deleted_at`.
 *
 * No foreign keys: `actor_user_id` is an Identity `user_id` reference (Care never FKs to
 * Identity) and `entity_id` points at cross-module numeric ids; audit must also survive the
 * soft-delete of any Care row it references, so it does not FK to Care tables either.
 *
 * Deliberate defaults (CLAUDE.md §7 exception, per data-model.md): `created_at DEFAULT NOW()`
 * is a server-authoritative timestamp (never client-supplied) and `metadata DEFAULT '{}'`
 * guarantees a non-null JSON object. The identifying columns carry no default.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE audit_logs (
        id BIGSERIAL PRIMARY KEY,
        actor_user_id BIGINT NOT NULL,
        action VARCHAR(80) NOT NULL,
        entity_type VARCHAR(60) NOT NULL,
        entity_id BIGINT,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // "trail for one resource" — GET /audit-logs?entityType=&entityId= (equality, then equality composite).
  await knex.raw(
    `CREATE INDEX idx_audit_logs_entity_type_entity_id ON audit_logs (entity_type, entity_id);`,
  );
  // "everything one actor did" — GET /audit-logs?actorUserId=.
  await knex.raw(`CREATE INDEX idx_audit_logs_actor_user_id ON audit_logs (actor_user_id);`);
  // time-ordered admin read + default sort/keyset cursor (created_at DESC, id DESC).
  await knex.raw(`CREATE INDEX idx_audit_logs_created_at ON audit_logs (created_at DESC);`);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS audit_logs CASCADE;`);
}
