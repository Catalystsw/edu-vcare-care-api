import type {Knex} from 'knex';

/**
 * `ai_inferences` — the Phase-2a AI SPEND-AND-OUTCOME record (docs/ai/spec.md §2.1).
 *
 * NOT a clinical record. Every parse attempt that reaches the provider (or a cache of it) writes
 * exactly one row — `succeeded`, `failed` or `refused` — with the provider's REAL token counts. A
 * spend log of successes only would hide real cost.
 *
 * THE COMPLAINT TEXT IS NEVER STORED (ADR 0011). The only derivatives that reach this table are
 * `input_sha256` (a non-reversible fingerprint of the NORMALIZED text) and `input_chars`. There is
 * deliberately no `complaint`, `prompt`, `raw_output` or `error_message` column: a column that
 * cannot exist cannot leak, and an advisory spend record must never become an unaudited shadow
 * clinical record. `output` holds ONLY the validated, allow-listed result (§2.2) — scalars plus at
 * most ten bounded symptom labels.
 *
 * `requested_by_user_id` is an Identity `user_id` REFERENCE and is deliberately NOT an FK: Care
 * never FKs into Identity's database (CLAUDE.md §1). This table has no FKs at all.
 *
 * NO `updated_at`, NO `deleted_at` — a deliberate, documented exception to the soft-delete rule
 * (CLAUDE.md §7 applies soft-delete to PROFILES and RECORDS; this is neither). The row is
 * append-only (no service or SQL path updates one), and 30-day retention requires a REAL delete:
 * a soft-delete would keep the fingerprint forever and defeat the retention window entirely.
 *
 * `TIMESTAMPTZ` UTC throughout; `created_at` is server-authoritative and is the retention scan key.
 * No FK dependency, so its position in the migration order is free.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE ai_inferences (
        id BIGSERIAL PRIMARY KEY,
        public_id UUID NOT NULL DEFAULT gen_random_uuid(),
        kind VARCHAR(40) NOT NULL,
        requested_by_user_id BIGINT NOT NULL,
        input_sha256 CHAR(64) NOT NULL,
        input_chars INT NOT NULL,
        status VARCHAR(20) NOT NULL,
        output JSONB,
        error_code VARCHAR(60),
        red_flag BOOLEAN NOT NULL,
        model VARCHAR(60) NOT NULL,
        prompt_version VARCHAR(20) NOT NULL,
        input_tokens INT NOT NULL,
        output_tokens INT NOT NULL,
        latency_ms INT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

        -- Enum-likes mirror src/app/ai/enums.ts exactly (CLAUDE.md §4). \`kind\` is a VARCHAR CHECK
        -- rather than a single-value column so a later capability is an append-only CHECK change.
        CONSTRAINT chk_ai_inferences_kind
            CHECK (kind IN ('complaint_parse')),
        CONSTRAINT chk_ai_inferences_status
            CHECK (status IN ('succeeded', 'failed', 'refused')),

        -- The fingerprint is lower-case hex SHA-256 by construction; the CHECK makes a writer that
        -- forgets \`.toLowerCase()\` (or tries to smuggle text in) fail at the DB, not silently.
        CONSTRAINT chk_ai_inferences_input_sha256
            CHECK (input_sha256 ~ '^[0-9a-f]{64}$'),
        CONSTRAINT chk_ai_inferences_input_chars
            CHECK (input_chars > 0),

        CONSTRAINT chk_ai_inferences_tokens
            CHECK (input_tokens >= 0 AND output_tokens >= 0),
        CONSTRAINT chk_ai_inferences_latency_ms
            CHECK (latency_ms >= 0),

        -- Biconditionals, not one-way implications: \`output\` is present EXACTLY when the attempt
        -- succeeded, and \`error_code\` is present EXACTLY when it did not. A "successful" row with
        -- no output, or a failed row that quietly carries a result, is unrepresentable.
        CONSTRAINT chk_ai_inferences_output_presence
            CHECK ((status = 'succeeded') = (output IS NOT NULL)),
        CONSTRAINT chk_ai_inferences_error_presence
            CHECK ((status = 'succeeded') = (error_code IS NULL))
    );
  `);

  // \`red_flag\` carries NO DEFAULT on purpose: it is a SAFETY column, so the writer must state it
  // explicitly on every path (false on failure). A default would let a forgotten assignment read as
  // "not an emergency".
  await knex.raw(`
    COMMENT ON COLUMN ai_inferences.red_flag IS
      'Safety flag; NO default - the writer sets it explicitly on every path (ai spec §2.1).';
  `);
  await knex.raw(`
    COMMENT ON COLUMN ai_inferences.input_sha256 IS
      'SHA-256 of the NORMALIZED complaint. The complaint text itself is never stored (ADR 0011).';
  `);
  await knex.raw(`
    COMMENT ON COLUMN ai_inferences.model IS
      'The model the provider ACTUALLY served (response.model), not the configured name.';
  `);
  await knex.raw(`
    COMMENT ON TABLE ai_inferences IS
      'Phase-2a AI spend-and-outcome records. Advisory, never clinical. Hard-deleted after AI_RETENTION_DAYS by npm run purge:ai.';
  `);

  // External addressing (PRD #8) — the `id` echoed by POST /ai/complaint-parses and by every
  // GET /ai/inferences item. Numeric ids never leave the service.
  await knex.raw(`
    CREATE UNIQUE INDEX uq_ai_inferences_public_id ON ai_inferences (public_id);
  `);

  // THE ONLY LIST PATH: the GET /ai/inferences own-history keyset read —
  //   WHERE requested_by_user_id = ? AND (created_at, id) < (?, ?)
  //   ORDER BY created_at DESC, id DESC
  // Equality column first, then the range/sort columns, with `id` included so the total-order
  // tie-break is index-ordered too (CLAUDE.md §7). `requested_by_user_id` deliberately has NO
  // standalone index: it is this index's leading column.
  await knex.raw(`
    CREATE INDEX idx_ai_inferences_requested_by_user_id_created_at
      ON ai_inferences (requested_by_user_id, created_at DESC, id DESC);
  `);

  // The retention purge scan —
  //   WHERE created_at < :cutoff ORDER BY created_at LIMIT :batch FOR UPDATE SKIP LOCKED
  // (scripts/purge-ai-inferences.ts, ai spec §15) — and the day-bounded spend rollups the runbook
  // uses to answer "what did AI cost yesterday?".
  await knex.raw(`
    CREATE INDEX idx_ai_inferences_created_at ON ai_inferences (created_at);
  `);

  // Duplicate-content forensics: "has this exact complaint been parsed before, and what did it
  // cost?" — the DB-side answer to a spend question when the Redis content-hash cache is cold or
  // down. Not a uniqueness constraint: the same fingerprint legitimately recurs across users/days.
  await knex.raw(`
    CREATE INDEX idx_ai_inferences_input_sha256 ON ai_inferences (input_sha256);
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS ai_inferences CASCADE;`);
}
