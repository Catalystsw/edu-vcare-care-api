// Plain domain object (CLAUDE.md §5.1) — no decorators, no DB knowledge. Mirrors one `icd10_codes`
// row after the repository has narrowed the bigint id and defaulted the array columns.
//
// PUBLIC REFERENCE DATA, not clinical data: every field here is a verbatim published ICD-10-CM
// FY2026 value from the CDC/NCHS release. Nothing about a patient, a doctor or a consultation
// reaches this class, which is why reading it needs no AuditLog entry (docs/icd10/spec.md §10).
//
// THE EMBEDDING IS DELIBERATELY ABSENT. A 1536-dim vector is only ever an operand of `<=>` inside
// SQL — no caller can use the raw floats, and projecting them would move ~3 KB per row across the
// wire for nothing. `score` carries the only part of the vector computation that matters.
export class Icd10Code {
  id!: number;
  code!: string; // dotted published form, 'I21.9'
  codeDotless!: string; // 'I219' — the CDC order file's spelling and the exact-lookup key
  description!: string;
  shortDescription!: string | null;
  // False for a category header ('I21'), which must never be assigned to a record.
  isBillable!: boolean;
  chapterNumber!: number | null;
  chapterDesc!: string | null;
  sectionId!: string | null; // 'I20-I25'
  sectionDesc!: string | null;
  parentCode!: string | null;
  // Published synonyms. Frequently EMPTY — only 14% of entries carry an inclusion term and ~21%
  // appear in the alphabetic index (docs/icd10/spec.md §3.3). Never null: '[]' so readers never
  // branch.
  inclusionTerms!: string[];
  indexTerms!: string[];
  // Cosine SIMILARITY in [0,1] (1 - distance), not a distance. Set to 1 on the exact-code path so
  // every result the endpoint returns is comparable on one scale.
  score!: number;

  constructor(partial: Partial<Icd10Code>) {
    Object.assign(this, partial);
  }
}
