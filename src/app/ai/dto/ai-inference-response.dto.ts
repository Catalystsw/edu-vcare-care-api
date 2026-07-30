import type {AiInference} from '../entity/ai-inference.entity';
import type {AiUrgency} from '../enums';

// GET /ai/inferences item DTO (ai spec §3.3) — the caller's own spend-and-outcome history.
//
// Projects `suggestedSpecialtySlug` FROM THE STORED JSONB rather than resolving specialty rows, so a
// page of history costs exactly one query — no N+1 across the page (CLAUDE.md §7, §17). The trade is
// deliberate: the list shows the slug that was allow-listed at parse time, which is also the honest
// historical record.
//
// `inputSha256` is NEVER returned by either endpoint: an internal spend/forensics fingerprint with no
// client use. Token counts and latency ARE returned — this is the caller's own spend record.
export class AiInferenceDto {
  id: string; // public_id (UUID)
  kind: string;
  status: string;
  urgency: AiUrgency | null; // from `output`; null unless succeeded
  symptoms: string[]; // [] unless succeeded
  durationDays: number | null;
  suggestedSpecialtySlug: string | null; // the stored, allow-listed slug
  redFlag: boolean;
  cached: boolean;
  model: string;
  promptVersion: string;
  inputChars: number;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  errorCode: string | null;
  createdAt: string;

  private constructor(entity: AiInference) {
    const output = entity.output;

    this.id = entity.publicId;
    this.kind = entity.kind;
    this.status = entity.status;
    this.urgency = output?.urgency ?? null;
    this.symptoms = output?.symptoms ?? [];
    this.durationDays = output?.durationDays ?? null;
    this.suggestedSpecialtySlug = output?.suggestedSpecialtySlug ?? null;
    this.redFlag = entity.redFlag;
    this.cached = output?.cached ?? false;
    this.model = entity.model;
    this.promptVersion = entity.promptVersion;
    this.inputChars = entity.inputChars;
    this.inputTokens = entity.inputTokens;
    this.outputTokens = entity.outputTokens;
    this.latencyMs = entity.latencyMs;
    this.errorCode = entity.errorCode;
    this.createdAt = entity.createdAt.toISOString();
  }

  static from(entity: AiInference): AiInferenceDto {
    return new AiInferenceDto(entity);
  }
}
