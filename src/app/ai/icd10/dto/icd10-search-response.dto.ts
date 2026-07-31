import type {Icd10Code} from '../entity/icd10-code.entity';
import type {Icd10MatchMode} from '../types';

// Response DTOs (CLAUDE.md §5.3) — controllers return these, NEVER entities.
//
// The internal `id` is deliberately not exposed: the CODE is the public identifier of an ICD-10
// entry, it is globally stable across our database, and leaking a row id would invite a
// `GET /icd10/:id` surface that has no reason to exist.

export class Icd10CodeDto {
  code!: string;
  description!: string;
  shortDescription!: string | null;
  isBillable!: boolean;
  chapter!: string | null;
  section!: string | null;
  sectionId!: string | null;
  parentCode!: string | null;
  // Published synonyms, echoed so a doctor can see WHY a code surfaced for their phrasing. Often
  // empty — that is the source data's shape, not a bug (docs/icd10/spec.md §3.3).
  inclusionTerms!: string[];
  // Cosine similarity in [0,1], rounded to 4 decimals. Rounding is presentational only — ranking
  // already happened in SQL at full precision — and stops a UI from implying that a 0.7431 vs
  // 0.7429 gap is meaningful.
  score!: number;

  static from(entity: Icd10Code): Icd10CodeDto {
    const dto = new Icd10CodeDto();
    dto.code = entity.code;
    dto.description = entity.description;
    dto.shortDescription = entity.shortDescription;
    dto.isBillable = entity.isBillable;
    dto.chapter = entity.chapterDesc;
    dto.section = entity.sectionDesc;
    dto.sectionId = entity.sectionId;
    dto.parentCode = entity.parentCode;
    dto.inclusionTerms = entity.inclusionTerms;
    dto.score = Math.round(entity.score * 10_000) / 10_000;
    return dto;
  }
}

export class Icd10SearchDto {
  // The NORMALIZED query (whitespace-collapsed, trimmed) — echoed so a caller can see exactly what
  // was searched for. Safe to echo: it is the caller's own input returned to the caller, and it is
  // still never written to a log, a row, or an audit entry.
  query!: string;
  // How the result set was produced. Surfaced because the two modes have very different failure
  // characteristics: `exact_code` is a deterministic lookup that is either right or empty, while
  // `semantic` is a ranked SUGGESTION that can be confidently wrong. A UI that cannot tell them
  // apart cannot present them honestly.
  mode!: Icd10MatchMode;
  count!: number;
  // Always an ADVISORY list. Nothing here is written to a medical record by this service — the
  // assigned doctor sets `diagnosis_code` themselves (CLAUDE.md §13.14).
  results!: Icd10CodeDto[];

  static from(query: string, mode: Icd10MatchMode, entities: Icd10Code[]): Icd10SearchDto {
    const dto = new Icd10SearchDto();
    dto.query = query;
    dto.mode = mode;
    dto.results = entities.map(Icd10CodeDto.from);
    dto.count = dto.results.length;
    return dto;
  }
}
