import type {Knex} from 'knex';
import {env} from '../../../../lib/config/env';
import {db} from '../../../../lib/knex/knex';
import {Icd10Code} from '../entity/icd10-code.entity';
import type {Icd10KnnParams, Icd10CodeRow, Icd10ScoredRow} from '../types';

// Read-only. The sole writer of `icd10_codes` is scripts/ingest-icd10.ts, which owns its own SQL.

// Explicit projection — never `SELECT *` (CLAUDE.md §5.4). `embedding` is excluded everywhere: a
// 1536-component vector is only ever an operand of `<=>` inside SQL.
const ICD10_COLUMNS = [
  'id',
  'code',
  'code_dotless',
  'description',
  'short_description',
  'is_billable',
  'chapter_number',
  'chapter_desc',
  'section_id',
  'section_desc',
  'parent_code',
  'inclusion_terms',
  'index_terms',
] as const;

function toEntity(row: Icd10ScoredRow): Icd10Code {
  return new Icd10Code({
    id: Number(row.id),
    code: row.code,
    codeDotless: row.code_dotless,
    description: row.description,
    shortDescription: row.short_description,
    isBillable: row.is_billable,
    chapterNumber: row.chapter_number,
    chapterDesc: row.chapter_desc,
    sectionId: row.section_id,
    sectionDesc: row.section_desc,
    parentCode: row.parent_code,
    inclusionTerms: row.inclusion_terms ?? [],
    indexTerms: row.index_terms ?? [],
    score: row.score,
  });
}

// A deterministic hit scores a perfect 1, so a mixed result list stays on one comparable scale.
const EXACT_MATCH_SCORE = 1;

export async function findByCodeDotless(codeDotless: string, conn: Knex = db): Promise<Icd10Code | null> {
  const row = await conn('icd10_codes')
    .select(ICD10_COLUMNS)
    .where({code_dotless: codeDotless})
    .first<Icd10CodeRow | undefined>();
  return row ? toEntity({...row, score: EXACT_MATCH_SCORE}) : null;
}

export async function findChildren(
  parentCode: string,
  limit: number,
  includeHeaders: boolean,
  conn: Knex = db,
): Promise<Icd10Code[]> {
  const query = conn('icd10_codes').select(ICD10_COLUMNS).where({parent_code: parentCode}).orderBy('code').limit(limit);
  if (!includeHeaders) query.where({is_billable: true});
  return ((await query) as Icd10CodeRow[]).map((row) => toEntity({...row, score: EXACT_MATCH_SCORE}));
}

// Cosine kNN. Raw SQL because the builder cannot express `<=>` or the halfvec cast.
//
// The vector is BOUND as one parameter, never interpolated — that is both the injection boundary
// and what keeps Postgres from compiling a new plan per distinct vector.
//
// `<=>` returns DISTANCE, so ordering is ascending while the reported score (1 - distance) is
// descending. Getting that backwards returns the least relevant codes, which still looks plausible.
//
// The billable filter is a SQL literal, never a bound parameter: Postgres only uses a partial index
// when the WHERE provably implies its predicate, and a parameter here would silently disqualify
// idx_icd10_codes_embedding_billable and fall back to a full scan.
export async function searchByEmbedding(params: Icd10KnnParams, conn: Knex = db): Promise<Icd10Code[]> {
  const {embedding, limit, includeHeaders, minScore} = params;
  const literal = `[${embedding.join(',')}]`;

  // Runs in a transaction ONLY so `SET LOCAL hnsw.ef_search` is scoped to this query and reverts
  // when it ends — a bare SET would leak the setting to every later query on the pooled connection.
  //
  // WHY RAISE IT: HNSW is an APPROXIMATE index, and pgvector's default `ef_search = 40` measurably
  // loses correct answers on this corpus. Measured against a brute-force scan of the same rows:
  // `stroke` should return `I63.9` at 0.474 as rank 1, and at ef_search=40 the index did not return
  // it at all; `broken wrist` likewise missed `S67.31XS` (0.625). The rows and vectors were correct
  // in both cases — the graph traversal simply never visited them.
  //
  // ef_search must be >= LIMIT, and higher values cost latency roughly linearly while recall
  // saturates. `ICD10_HNSW_EF_SEARCH` (default 200) is the dial.
  return conn.transaction(async (trx) => {
    await trx.raw(`SET LOCAL hnsw.ef_search = ${Math.max(env.icd10.hnswEfSearch, limit)};`);
    const {rows} = await trx.raw<{rows: Icd10ScoredRow[]}>(
      `
        SELECT ${ICD10_COLUMNS.join(', ')},
               1 - (embedding <=> ?::halfvec(1536)) AS score
          FROM icd10_codes
         WHERE embedding IS NOT NULL
               ${includeHeaders ? '' : 'AND is_billable = true'}
           AND 1 - (embedding <=> ?::halfvec(1536)) >= ?
      ORDER BY embedding <=> ?::halfvec(1536)
         LIMIT ?
      `,
      [literal, literal, minScore, literal, limit],
    );
    return rows.map(toEntity);
  });
}

// Distinguishes "the ingest script never ran" from "the provider is down". EXISTS, not COUNT(*):
// the answer is a boolean and this runs before every semantic search.
export async function hasEmbeddedCodes(conn: Knex = db): Promise<boolean> {
  const {rows} = await conn.raw<{rows: Array<{exists: boolean}>}>(
    `SELECT EXISTS (SELECT 1 FROM icd10_codes WHERE embedding IS NOT NULL) AS exists;`,
  );
  return rows[0]?.exists === true;
}

export {ICD10_COLUMNS};
