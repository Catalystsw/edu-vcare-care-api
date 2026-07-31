import type {Knex} from 'knex';

/**
 * `icd10_codes` — the Phase-2b ICD-10-CM reference catalog with embeddings (docs/icd10/spec.md §2).
 *
 * Read-mostly PUBLIC REFERENCE data, not clinical and not patient data: every row is a verbatim
 * published FY2026 entry from the CDC/NCHS release. Written only by `npm run ingest:icd10`.
 *
 * NO SOFT DELETE — a documented exception to CLAUDE.md §7, which applies soft-delete to profiles
 * and records. This is a replaceable published catalog; a yearly release is an idempotent re-run,
 * not a tombstone trail.
 *
 * NO FOREIGN KEYS in either direction. `medical_records.diagnosis_code` stays a free VARCHAR that
 * the assigned doctor sets by hand (CLAUDE.md §13.14) — an FK would couple a clinical write path to
 * this module and break ADR 0010's one-way edge.
 *
 * NO SEARCH-LOG TABLE, deliberately. A doctor's free-text query is as clinically identifying as a
 * complaint, so ADR 0011's no-raw-text-at-rest rule applies to it. Only Redis token counters exist.
 */
export async function up(knex: Knex): Promise<void> {
  // Kept out of the existing extensions migration because history is append-only (CLAUDE.md §7).
  // Needs an image shipping pgvector >= 0.7 for `halfvec` — `pgvector/pgvector:pg16` in
  // docker-compose.yml and ci.yml. Plain `postgres:16` fails loudly here, before any table exists.
  await knex.raw(`CREATE EXTENSION IF NOT EXISTS vector;`);

  await knex.raw(`
    CREATE TABLE icd10_codes (
        id BIGSERIAL PRIMARY KEY,

        -- Dotted published form ('I21.9') and the CDC order file's dotless spelling ('I219'), so
        -- 'i21.9', 'I219' and 'I21.9' all resolve through one index.
        code VARCHAR(8) NOT NULL,
        code_dotless VARCHAR(7) NOT NULL,

        description TEXT NOT NULL,
        short_description VARCHAR(120),

        -- FALSE for a category header ('I21'), which must never be assigned to a record. Headers
        -- are embedded so a vague query still lands somewhere useful, but excluded by default.
        is_billable BOOLEAN NOT NULL,

        chapter_number SMALLINT,
        chapter_desc TEXT,
        section_id VARCHAR(16),
        section_desc TEXT,
        parent_code VARCHAR(8),

        -- Published synonyms. Frequently empty: only 14% of tabular entries carry an inclusion term
        -- and ~21% appear in the alphabetic index. '{}' not NULL, so readers never branch.
        inclusion_terms TEXT[] NOT NULL DEFAULT '{}',
        index_terms TEXT[] NOT NULL DEFAULT '{}',

        -- Exactly the string that was embedded, plus its fingerprint. sha256 is the resumability
        -- key: a re-run re-embeds a row only when its chunk actually changed.
        chunk_text TEXT NOT NULL,
        chunk_sha256 CHAR(64) NOT NULL,

        -- HALFVEC (16-bit) rather than the 32-bit vector type: half the storage for a quantization
        -- error far below the score gaps that separate ICD-10 candidates. NULLABLE because ingest
        -- is two phases (upsert all rows, then embed), so a crash mid-embed leaves rows the next
        -- run finishes rather than redoes.
        embedding halfvec(1536),
        embedding_model VARCHAR(64),
        embedding_dimensions SMALLINT,
        embedded_at TIMESTAMPTZ,

        release_year SMALLINT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

        -- Enforced at the DB so a parser bug cannot seed malformed codes a doctor would copy onto
        -- a record.
        --
        -- NOTE the '{0,1}' where a regex would normally read '?'. knex.raw() treats '?' as a BIND
        -- PLACEHOLDER, so a literal '?' inside SQL text is rewritten: '(\.[0-9A-Z]{1,4})?$' was
        -- stored by Postgres as '(\.[0-9A-Z]{1,4})$1$', which makes the dot-group mandatory AND
        -- appends an unsatisfiable '$1$' — rejecting every code, dotted or not. Caught only by
        -- inserting real rows. '{0,1}' is exactly equivalent and contains no '?'.
        CONSTRAINT chk_icd10_codes_code
            CHECK (code ~ '^[A-Z][0-9A-Z]{2}(\\.[0-9A-Z]{1,4}){0,1}$'),
        CONSTRAINT chk_icd10_codes_code_dotless
            CHECK (code_dotless ~ '^[A-Z][0-9A-Z]{2,6}$'),
        CONSTRAINT chk_icd10_codes_chunk_sha256
            CHECK (chunk_sha256 ~ '^[0-9a-f]{64}$'),
        CONSTRAINT chk_icd10_codes_release_year
            CHECK (release_year BETWEEN 2015 AND 2100),

        -- A biconditional: the vector and the provenance explaining it are present together or
        -- absent together. A vector with no recorded model is unattributable — you could never
        -- tell which rows need re-embedding after a model change.
        CONSTRAINT chk_icd10_codes_embedding_provenance
            CHECK (
                (embedding IS NULL) =
                (embedding_model IS NULL AND embedding_dimensions IS NULL AND embedded_at IS NULL)
            )
    );
  `);

  await knex.raw(`
    COMMENT ON TABLE icd10_codes IS
      'ICD-10-CM reference catalog + embeddings (Phase 2b). Public reference data, never clinical.';
  `);

  // Catalog identity, and the ingest upsert's conflict target.
  await knex.raw(`CREATE UNIQUE INDEX uq_icd10_codes_code ON icd10_codes (code);`);
  // The exact-code short-circuit: WHERE code_dotless = ?
  await knex.raw(`CREATE UNIQUE INDEX uq_icd10_codes_code_dotless ON icd10_codes (code_dotless);`);
  // Sibling expansion after an exact hit. Partial — top-level categories have no parent.
  await knex.raw(`
    CREATE INDEX idx_icd10_codes_parent_code ON icd10_codes (parent_code) WHERE parent_code IS NOT NULL;
  `);

  // THE HOT PATH — cosine kNN over BILLABLE codes only. Deliberately PARTIAL: indexing all 98k
  // rows instead of the 74.7k billable ones costs ~+150 MiB to serve `includeHeaders=true`, a rare
  // non-default path that falls back to an exact scan instead. m/ef are pgvector's defaults, which
  // suit ~75k rows. `halfvec_cosine_ops` matches the column; cosine because OpenAI vectors are
  // normalized and the endpoint reports 1 - distance directly.
  await knex.raw(`
    CREATE INDEX idx_icd10_codes_embedding_billable ON icd10_codes
      USING hnsw (embedding halfvec_cosine_ops) WITH (m = 16, ef_construction = 64)
      WHERE is_billable = true AND embedding IS NOT NULL;
  `);

  // The ingest resume scan. Partial, so it is empty (and free) in the fully-embedded steady state.
  await knex.raw(`
    CREATE INDEX idx_icd10_codes_pending_embedding ON icd10_codes (id) WHERE embedding IS NULL;
  `);
  // The yearly refresh's stale sweep.
  await knex.raw(`CREATE INDEX idx_icd10_codes_release_year ON icd10_codes (release_year);`);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP TABLE IF EXISTS icd10_codes CASCADE;`);
  // The extension is NOT dropped: it is database-scoped shared infrastructure another schema may
  // depend on — the same posture the btree_gist migration takes.
}
