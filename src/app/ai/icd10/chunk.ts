import {createHash} from 'crypto';
import type {Icd10IngestRow, Icd10ParsedCode} from './types';

// THE CHUNK TEMPLATE (docs/icd10/spec.md §3) — what text represents an ICD-10 code in vector space.
//
// One code = one chunk. No windowing or overlap: an entry is already an atomic unit of ~60-70
// tokens, far below the model's 8192 limit, and splitting would manufacture partial codes that can
// never be assigned to a record.
//
// USED BY THE INGEST SCRIPT ONLY. The query side embeds the doctor's text verbatim.
//
// NO LABELS AND NO METADATA IN THE EMBEDDED TEXT — the most important rule here, and a MEASURED
// one. The first version emitted `Code: … / Diagnosis: … / Chapter: … / Section: … / Parent
// category: … / Billable: …`. Every one of those lines is IDENTICAL across large families of codes,
// so they pulled each chunk toward a shared centroid: scores collapsed into a ~0.03 band and decoys
// routinely outranked the right answer. Measured against the full billable circulatory chapter
// (1,427 codes) over 8 lay-phrase queries, dropping them moved top-5 from 4/8 to 6/8 and MRR from
// 0.490 to 0.507 — "stroke" went from rank 12 to rank 1, "heart attack" from 7 to 3.
//
// The metadata is NOT lost: it lives in real COLUMNS, is returned in the API response, and drives
// the `is_billable` filter and the exact-code path. It simply has no business inside a vector.
//
// It is NOT a uniform win — "blood clot in the lung" regressed from rank 6 to rank 40. The chunk
// format is a second-order effect (docs/icd10/spec.md §3.2).
//
// NOT HERE EITHER: lay synonyms. "heart attack" appears zero times in the CDC index and order file,
// so nothing in the public release supplies the lay→clinical bridge. That rests on the embedding
// model and is measured, not assumed (ADR 0014).

// Both synonym lists have a long tail; unbounded, a few rows would carry 400-token chunks whose
// length alone skews their similarity against ordinary ones.
const MAX_INCLUSION_TERMS = 8;
const MAX_INDEX_TERMS = 6;

// Pure and deterministic — which is what makes `chunkSha256` a valid "has this changed?" test.
//
// CLINICAL TEXT ONLY: the description followed by its published synonyms. No labels, no code, no
// chapter, no section, no billability. That is a MEASURED decision, not a stylistic one — see the
// header note above and docs/icd10/spec.md §3.2.
export function buildChunkText(code: Icd10ParsedCode): string {
  const parts = [
    code.description,
    ...dedupe(code.inclusionTerms).slice(0, MAX_INCLUSION_TERMS),
    ...dedupe(code.indexTerms).slice(0, MAX_INDEX_TERMS),
  ];
  // '. ' rather than newlines: the parts are all noun phrases describing ONE concept, and sentence
  // separation reads to the model as continuous prose rather than a form.
  return parts.join('. ');
}

// Lower-case hex, matching the CHECK on `icd10_codes.chunk_sha256`.
export function chunkSha256(chunkText: string): string {
  return createHash('sha256').update(chunkText, 'utf8').digest('hex');
}

export function toIngestRow(code: Icd10ParsedCode): Icd10IngestRow {
  const chunkText = buildChunkText(code);
  return {...code, chunkText, chunkSha256: chunkSha256(chunkText)};
}

// Case-insensitive de-dupe preserving published order and first-seen casing. The two synonym
// sources overlap heavily, and repeating a phrase adds weight without adding information.
function dedupe(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of terms) {
    const term = raw.replace(/\s+/g, ' ').trim();
    if (term.length === 0 || seen.has(term.toLowerCase())) continue;
    seen.add(term.toLowerCase());
    out.push(term);
  }
  return out;
}

export {MAX_INCLUSION_TERMS, MAX_INDEX_TERMS};
