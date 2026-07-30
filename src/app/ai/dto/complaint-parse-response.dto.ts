import type {Specialty} from '../../specialties/entity/specialty.entity';
import {advisoryFor} from '../advisory';
import type {AiInference} from '../entity/ai-inference.entity';
import {AiUrgency} from '../enums';
import type {SuggestedSpecialtyDto} from './types';

// POST /ai/complaint-parses response DTO (ai spec §3.3). Controllers return this, never the entity.
//
// `suggestedSpecialty` is a CATALOG OBJECT, not the model's raw string: it can only be built from a
// row the specialties service returned, so the response structurally cannot carry a fabricated slug.
// `advisory` is a SERVER constant selected from (redFlag, urgency) — never model prose.
//
// `inputSha256` is deliberately absent: it is an internal spend/forensics fingerprint with no client
// use, and so are the token counts on this endpoint (they surface on GET /ai/inferences).
export class ComplaintParseDto {
  id: string; // public_id (UUID) — the numeric id never leaves the service
  symptoms: string[];
  durationDays: number | null;
  urgency: AiUrgency;
  suggestedSpecialty: SuggestedSpecialtyDto | null;
  redFlag: boolean;
  advisory: string;
  model: string;
  promptVersion: string;
  createdAt: string;

  private constructor(inference: AiInference, specialty: Specialty | null) {
    const output = inference.output;
    // A succeeded row always has `output` (a DB biconditional), but the field is nullable in the
    // type, so fall back to empty/routine rather than risking a runtime throw in the response path.
    const urgency = output?.urgency ?? AiUrgency.Routine;
    const redFlag = output?.redFlag ?? inference.redFlag;

    this.id = inference.publicId;
    this.symptoms = output?.symptoms ?? [];
    this.durationDays = output?.durationDays ?? null;
    this.urgency = urgency;
    this.suggestedSpecialty = specialty
      ? {id: specialty.publicId, name: specialty.name, slug: specialty.slug}
      : null;
    this.redFlag = redFlag;
    this.advisory = advisoryFor(redFlag, urgency);
    this.model = inference.model;
    this.promptVersion = inference.promptVersion;
    this.createdAt = inference.createdAt.toISOString();
  }

  static from(inference: AiInference, specialty: Specialty | null): ComplaintParseDto {
    return new ComplaintParseDto(inference, specialty);
  }
}
