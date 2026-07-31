import {Icd10CodeDto} from './icd10-search-response.dto';
import type {Icd10Code} from '../entity/icd10-code.entity';
import type {Icd10AskOutput} from '../types';

// Response DTO for POST /ai/icd10/ask (docs/icd10/spec.md §5b.1).
//
// The RETRIEVED CANDIDATES ARE ALWAYS RETURNED, even when the model recommends one of them. That is
// deliberate: it is what makes the answer auditable. A doctor can see the shortlist the model was
// given and judge whether the pick is reasonable — and it makes the "RAG reranked the list" claim
// visible instead of asserted.
export class Icd10AskDto {
  // The normalized question, echoed back.
  question!: string;
  // Plain-language reply naming the recommended code.
  answer!: string;
  // The code the model chose — GUARANTEED to be one of `candidates`, or null. The service rejects
  // any other value rather than passing it through (spec §5b.3).
  recommendedCode!: string | null;
  confidence!: 'high' | 'medium' | 'low';
  // Why this candidate beat the runners-up.
  reasoning!: string;
  // Present when the note is missing a detail the candidates disagree on (laterality, encounter
  // type, acute vs chronic). Null otherwise.
  clarifyingQuestion!: string | null;
  // True when the model judged that NO retrieved candidate is right. Directly exposes the limit of
  // retrieval: the answer can only be as good as the shortlist.
  noneFit!: boolean;
  // Every code the answer refers to, each verified against `candidates`.
  citedCodes!: string[];
  // The shortlist the model was given, in retrieval order with their cosine scores.
  candidates!: Icd10CodeDto[];

  static from(question: string, output: Icd10AskOutput, candidates: Icd10Code[]): Icd10AskDto {
    const dto = new Icd10AskDto();
    dto.question = question;
    dto.answer = output.answer;
    dto.recommendedCode = output.recommendedCode;
    dto.confidence = output.confidence;
    dto.reasoning = output.reasoning;
    dto.clarifyingQuestion = output.clarifyingQuestion;
    dto.noneFit = output.noneFit;
    dto.citedCodes = output.citedCodes;
    dto.candidates = candidates.map(Icd10CodeDto.from);
    return dto;
  }
}
