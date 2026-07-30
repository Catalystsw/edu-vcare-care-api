import type {ComplaintParseOutput} from '../types';

// Plain domain object (CLAUDE.md §5.1) — no decorators, no DB knowledge. Mirrors one
// `ai_inferences` row after the repository has narrowed the bigints to numbers.
//
// A SPEND-AND-OUTCOME record, not a clinical record. There is no complaint field and never will be:
// `inputSha256` (a non-reversible fingerprint of the normalized text) and `inputChars` are the only
// derivatives of the patient's words that exist here (ADR 0011).
//
// No `updatedAt`, no `deletedAt` — the row is append-only and retention is a HARD delete, because a
// soft-delete would keep the fingerprint past the 30-day window (ai spec §2.1).
export class AiInference {
  id!: number;
  publicId!: string;
  kind!: string;
  requestedByUserId!: number; // Identity user_id — a REFERENCE, never an FK
  inputSha256!: string;
  inputChars!: number;
  status!: string;
  // The validated, allow-listed result. Null unless `status === 'succeeded'` (a DB biconditional).
  output!: ComplaintParseOutput | null;
  // The stable AppError code on a non-success. Null iff `status === 'succeeded'`.
  errorCode!: string | null;
  redFlag!: boolean;
  model!: string; // what the provider ACTUALLY served, not the configured name
  promptVersion!: string;
  inputTokens!: number; // the provider's real numbers; 0 on a cache hit
  outputTokens!: number;
  latencyMs!: number;
  createdAt!: Date;

  constructor(partial: Partial<AiInference>) {
    Object.assign(this, partial);
  }
}
