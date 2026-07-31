import type {Icd10Code} from './entity/icd10-code.entity';

// icd10 type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/repo files).
// Shared by the search path AND scripts/ingest-icd10.ts: the writer and the reader must agree on
// the row contract, and a duplicated shape is how they stop agreeing.

// A raw `icd10_codes` row. `embedding` is absent on purpose — a 1536-dim vector is only ever an
// operand of `<=>` inside SQL, so projecting it would move ~3 KB/row for data no caller can use.
export interface Icd10CodeRow {
  id: string | number;
  code: string;
  code_dotless: string;
  description: string;
  short_description: string | null;
  is_billable: boolean;
  chapter_number: number | null;
  chapter_desc: string | null;
  section_id: string | null;
  section_desc: string | null;
  parent_code: string | null;
  inclusion_terms: string[] | null;
  index_terms: string[] | null;
}

// `score` is cosine SIMILARITY in [0,1] (1 - distance), not a distance.
export interface Icd10ScoredRow extends Icd10CodeRow {
  score: number;
}

// How a result set was produced. Exposed because the two modes fail differently: `exact_code` is
// deterministic and either right or empty; `semantic` is a suggestion that can be confidently wrong.
export type Icd10MatchMode = 'exact_code' | 'semantic';

export interface Icd10SearchParams {
  query: string;
  limit: number;
  includeHeaders: boolean;
  userId: number;
  correlationId?: string;
  // Opt OUT of the 24h query-embedding cache. The cache is built for /search's short, repeating
  // terms; an /ask note is up to 1,000 characters of clinical narrative that will essentially never
  // repeat, so caching it buys nothing and leaves a vector derived from clinical text sitting in
  // Redis for a day — outside AI_RETENTION_DAYS and outside every medical_records protection
  // (ADR 0011). Defaults to cached, so /search is unchanged.
  noCache?: boolean;
}

export interface Icd10SearchResult {
  query: string;
  mode: Icd10MatchMode;
  results: Icd10Code[];
  cached: boolean;
  tokensSpent: number;
}

export interface Icd10KnnParams {
  embedding: number[];
  limit: number;
  includeHeaders: boolean;
  minScore: number;
}

// A worst-case charge already applied to both daily counters, carried so the caller's `finally`
// can reconcile it. Deliberately not shared with the `ai` module's identical shape — the two
// guards own different budgets (ADR 0013), and a shared type invites a shared counter.
export type Icd10Surface = 'search' | 'ask';

export interface TokenReservation {
  globalKey: string;
  userKey: string;
  reserved: number;
  // Which feature took it. Carried so a reconcile log line says which budget moved.
  surface: Icd10Surface;
}

// ── RAG (ask) ────────────────────────────────────────────────────────────────────────────────

export type Icd10Confidence = 'high' | 'medium' | 'low';

// The model's answer AFTER server-side validation. Every field here has already been checked:
// `recommendedCode` is one of the retrieved candidates or null, and every `citedCodes` entry is too.
// Nothing in this type can name a code we did not retrieve (docs/icd10/spec.md §5b.3).
export interface Icd10AskOutput {
  answer: string;
  recommendedCode: string | null;
  confidence: Icd10Confidence;
  reasoning: string;
  clarifyingQuestion: string | null;
  noneFit: boolean;
  citedCodes: string[];
}

export interface Icd10AskParams {
  question: string;
  includeHeaders: boolean;
  userId: number;
  correlationId?: string;
}

export interface Icd10AskResult {
  question: string;
  output: Icd10AskOutput;
  candidates: Icd10Code[];
  tokensSpent: number;
}

// ── Ingestion ────────────────────────────────────────────────────────────────────────────────

// One parsed catalog entry, before embedding. `chunk.ts` derives the embedded text from exactly
// these fields, so a row can be re-chunked from the database without re-downloading.
export interface Icd10ParsedCode {
  code: string;
  codeDotless: string;
  description: string;
  shortDescription: string | null;
  isBillable: boolean;
  chapterNumber: number | null;
  chapterDesc: string | null;
  sectionId: string | null;
  sectionDesc: string | null;
  parentCode: string | null;
  inclusionTerms: string[];
  indexTerms: string[];
}

export interface Icd10IngestRow extends Icd10ParsedCode {
  chunkText: string;
  chunkSha256: string;
}

export interface Icd10PendingRow {
  id: number;
  code: string;
  chunk_text: string;
}

// Hierarchy inherited down a tabular-XML walk. Chapter/section apply to every descendant;
// `parentCode` is the immediately enclosing <diag>.
export interface Icd10TabularContext {
  chapterNumber: number | null;
  chapterDesc: string | null;
  sectionId: string | null;
  sectionDesc: string | null;
  parentCode: string | null;
}

export interface Icd10IngestStats {
  parsed: number;
  upserted: number;
  embedded: number;
  skippedUnchanged: number;
  staleDeleted: number;
  tokens: number;
  estimatedCostUsd: number;
}
