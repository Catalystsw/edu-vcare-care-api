// Module type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/repo files).
import type {PaginationMeta} from '../../lib/types/types';
import type {Specialty} from '../specialties/entity/specialty.entity';
import type {AiInference} from './entity/ai-inference.entity';
import type {AiInferenceKind, AiInferenceStatus, AiUrgency} from './enums';

// The acting principal, resolved server-side from the verified JWT. `X-User-Id`, body fields and
// query params are never trusted (CLAUDE.md §14–15).
export interface AiCaller {
  userId: number;
  correlationId?: string;
}

// ── The `output` JSONB payload (ai spec §2.2) ─────────────────────────────────────────────────
// Written ONLY after the full validation chain (§6.2): the allow-listed slug, the hygiene-cleaned
// labels, and the coherence/backstop-settled flags. Scalars and one bounded string array — no free
// prose, no provider metadata, no text derived from the complaint beyond the symptom labels.
//
// `advisory` is deliberately ABSENT: it is derived from (redFlag, urgency) at response time, so a
// wording change never requires a data migration.
export interface ComplaintParseOutput {
  symptoms: string[];
  durationDays: number | null;
  // The ALLOW-LISTED catalog slug, or null. Never the model's raw string.
  suggestedSpecialtySlug: string | null;
  urgency: AiUrgency;
  redFlag: boolean;
  // The model proposed a slug that is not in the catalog — a prompt-tuning signal that stores no text.
  slugRejected: boolean;
  // The deterministic escalate-only backstop fired (ai spec §12.3), so "the model missed it, the
  // backstop caught it" is answerable from data.
  backstopMatched: boolean;
  // Served from the content-hash cache with zero spend.
  cached: boolean;
}

// What the validation chain produces before persistence: the payload plus the resolved catalog row
// (so the response can only ever carry a specialty the specialties service actually returned).
export interface ResolvedComplaintParse {
  output: ComplaintParseOutput;
  specialty: Specialty | null;
}

// What the service returns to the controller. The DTO derives `advisory` from the output.
export interface ComplaintParseResult {
  inference: AiInference;
  specialty: Specialty | null;
}

// ── Persistence ───────────────────────────────────────────────────────────────────────────────
// The insert payload. Every field is stated explicitly — `red_flag` has NO DB default because it is
// a safety column, and `output`/`error_code` are governed by biconditional CHECKs.
export interface NewAiInference {
  kind: AiInferenceKind;
  requestedByUserId: number;
  inputSha256: string;
  inputChars: number;
  status: AiInferenceStatus;
  output: ComplaintParseOutput | null;
  errorCode: string | null;
  redFlag: boolean;
  model: string;
  promptVersion: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

// Raw `ai_inferences` row (snake_case) as returned by the repository SELECT. BIGSERIAL/BIGINT arrive
// from pg as strings; `toEntity` narrows them to numbers.
export interface AiInferenceRow {
  id: string | number;
  public_id: string;
  kind: string;
  requested_by_user_id: string | number;
  input_sha256: string;
  input_chars: number;
  status: string;
  output: ComplaintParseOutput | null;
  error_code: string | null;
  red_flag: boolean;
  model: string;
  prompt_version: string;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  created_at: Date;
}

// Keyset cursor over the FIXED (created_at DESC, id DESC) ordering — the only indexed sort.
export interface AiInferenceCursor {
  createdAt: string; // ISO-8601
  id: number;
}

// Page request passed to the repository keyset read. Always scoped to one user by the caller.
export interface AiInferencePageParams {
  limit: number;
  cursor?: string;
}

// The list query as it arrives from the controller (post-DTO).
export interface AiInferenceListQuery {
  cursor?: string;
  limit?: number;
}

// A cursor-paginated result (shared shape via lib PaginationMeta).
export interface Page<T> {
  data: T[];
  meta: PaginationMeta;
}

// What one purge batch removed — token totals come back via `RETURNING` at no extra query cost, so
// the summary can report purged spend without a second scan (ai spec §15.2).
export interface PurgeBatchResult {
  deleted: number;
  inputTokens: number;
  outputTokens: number;
}

// ── Spend guard (ai spec §7) ──────────────────────────────────────────────────────────────────
// A handle on one reservation. Holding the resolved KEYS (not just the ids) means reconcile can
// never drift onto a different UTC day than the reserve did — a request straddling UTC midnight
// refunds the same counter it charged.
export interface TokenReservation {
  globalKey: string;
  userKey: string;
  reserved: number;
}

// The content-hash cache entry (`ai:hash:<sha256>`). Stores ONLY the validated output plus the
// model and prompt version — no user id, no inference id, no text. An entry whose `promptVersion`
// differs from the current constant is treated as a MISS (a prompt change must not serve stale
// structure).
export interface CachedComplaintParse {
  output: ComplaintParseOutput;
  model: string;
  promptVersion: string;
}
