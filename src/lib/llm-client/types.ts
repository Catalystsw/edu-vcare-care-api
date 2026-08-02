// lib/llm-client type aliases (CLAUDE.md §6 — no inline interfaces in client files).
// Nothing here references the `openai` SDK: the SDK's types stay inside llm-client.ts so a
// provider object can never leak across the seam (ai spec §4).

// One structured-output provider call. `instructions` is the TRUSTED channel (the system prompt);
// `input` is UNTRUSTED, delimited patient data. The caller supplies the schema — the client is
// deliberately capability-free: no tools, no conversation state, no sampling knobs.
export interface LlmJsonRequest {
  instructions: string;
  input: string;
  schemaName: string;
  schema: Readonly<Record<string, unknown>>;
  maxOutputTokens: number;
  // sha256(String(userId)) — an abuse signal for the provider, never an identifier (ai spec §4.2).
  userHash: string;
  correlationId?: string;
  // Per-call override of OPENAI_TIMEOUT_MS. Complaint parsing sends a short complaint and answers in
  // ~3s; the ICD-10 RAG call sends ten candidates and regularly needs longer (measured: a real call
  // timed out at the 10s default, then succeeded in ~18s). One global timeout cannot serve both, and
  // tuning it for the slow caller would make the fast one wait far too long to fail.
  timeoutMs?: number;
}

// ── Tool calling (Phase-2d booking agent, docs/booking-agent/spec.md §4) ──────────────────────
//
// The SECOND shape this client supports. Structurally different from LlmJsonRequest in one way that
// matters: a tool-calling turn is a CONVERSATION, so the caller supplies an ordered item list
// instead of a single `input` string, and the client returns either tool calls to execute or the
// final text. Everything else — bounded timeout, one bounded retry, accumulated usage, breaker,
// sanitized errors, `store:false`, `user: sha256(userId)`, no `previous_response_id` — is shared
// verbatim with `createJson`; there is exactly one retry loop in the client.

// One function the model may call. `parameters` is a JSON Schema; `strict` is always true at the
// call site, so the provider itself rejects malformed arguments before we ever see them (the
// server validates them AGAIN — a provider guarantee is not a security boundary).
export interface LlmToolDefinition {
  name: string;
  description: string;
  parameters: Readonly<Record<string, unknown>>;
}

// One item of the turn's conversation. `user` and `assistant` carry text; the other two are the
// tool-calling round trip. Deliberately NOT the SDK's own union — the SDK's types stay inside
// llm-client.ts so a provider object can never leak across the seam.
export type LlmConversationItem =
  | {kind: 'user'; text: string}
  | {kind: 'assistant'; text: string}
  // Echoed back verbatim from a previous `tool_calls` outcome. The provider requires the call it
  // made to precede the output we produced for it.
  | {kind: 'tool_call'; callId: string; name: string; argumentsJson: string}
  | {kind: 'tool_result'; callId: string; outputJson: string};

export interface LlmToolRequest {
  instructions: string;
  items: readonly LlmConversationItem[];
  tools: readonly LlmToolDefinition[];
  maxOutputTokens: number;
  userHash: string;
  correlationId?: string;
  timeoutMs?: number;
}

// One tool invocation the model asked for. `argumentsJson` is RAW, UNVALIDATED provider text — the
// caller parses and validates it, and a parse failure is a tool error the model can recover from,
// never a thrown 500.
export interface LlmToolCall {
  callId: string;
  name: string;
  argumentsJson: string;
}

// A tool-calling turn ends in one of four states. `refused`/`incomplete` are identical to the
// createJson outcomes; the split that matters is `tool_calls` (keep looping) vs `text` (done).
export type LlmToolOutcome =
  | {
      kind: 'tool_calls';
      calls: LlmToolCall[];
      usage: LlmUsage;
      model: string;
      responseId: string;
      latencyMs: number;
    }
  | {
      kind: 'text';
      text: string;
      usage: LlmUsage;
      model: string;
      responseId: string;
      latencyMs: number;
    }
  | {
      kind: 'refused';
      reason: 'model_refusal' | 'content_filter';
      usage: LlmUsage;
      model: string;
      responseId: string;
      latencyMs: number;
    }
  | {
      kind: 'incomplete';
      reason: string;
      usage: LlmUsage;
      model: string;
      responseId: string;
      latencyMs: number;
    };

// Provider-reported token spend. `totalTokens` is the figure the spend guard reconciles on: with
// prompt caching `inputTokens + outputTokens` diverges from the charged total, so the provider's
// own `total_tokens` is the honest number (as-built note, docs/ai/tasks.md).
export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

// The three outcomes the provider can LEGITIMATELY produce. Everything else throws an LlmError.
// `usage` is present on every variant — the spend guard's reconcile needs the truth even when the
// call produced nothing usable (ai spec §4.1, §7.4).
export type LlmCallOutcome =
  | {
      kind: 'ok';
      text: string;
      usage: LlmUsage;
      model: string;
      responseId: string;
      latencyMs: number;
    }
  | {
      kind: 'refused';
      // The provider's refusal MESSAGE is discarded — it can echo user content (ai spec §4.3).
      reason: 'model_refusal' | 'content_filter';
      usage: LlmUsage;
      model: string;
      responseId: string;
      latencyMs: number;
    }
  | {
      kind: 'incomplete';
      // A fixed enum-ish provider reason ('max_output_tokens' | 'unknown') — never free text.
      reason: string;
      usage: LlmUsage;
      model: string;
      responseId: string;
      latencyMs: number;
    };

// One embeddings call (docs/icd10/spec.md §4). `vectors` is IN INPUT ORDER — re-sorted from the
// provider's per-item `index`, never trusted to arrive ordered, because a permuted batch attaches
// every vector to the wrong ICD-10 code.
//
// Only `totalTokens` is carried: unlike a chat call there is no output-token dimension to an
// embedding, so input/output/total would be the same number written three times.
export interface EmbedOutcome {
  vectors: number[][];
  usage: {totalTokens: number};
  model: string;
  latencyMs: number;
}

export type BreakerState = 'closed' | 'open' | 'half_open';

// Read-only breaker view for the runbook + logs. Never part of /api/health: AI availability is not
// readiness, so a provider outage can never fail a health check (ai spec §13.3).
export interface BreakerSnapshot {
  state: BreakerState;
  consecutiveFailures: number;
  cooldownMs: number;
  openUntilMs: number | null;
}

// The cross-instance mirror payload stored at `ai:breaker:state` (ai spec §7.2).
export interface BreakerMirror {
  openUntilMs: number;
  cooldownMs: number;
}

// The ONLY fields of a provider error that may reach the logger (ai spec §4.5). Every value is a
// scalar read from an allow-listed property; an SDK error's `message`/`stack` — which can embed the
// serialized request body, i.e. the complaint — is never among them.
export interface SafeProviderLogFields {
  provider: 'openai';
  errName: string;
  providerStatus?: number;
  providerCode?: string;
  providerType?: string;
  requestId?: string;
  retryAfterMs?: number;
}

// The two (numeric-only) data fields an LlmError may carry.
export interface LlmErrorData {
  usage?: LlmUsage;
  retryAfterMs?: number;
}

// How the client classified a THROWN SDK error (ai spec §4.3). Type-only import of LlmError, so
// there is no runtime cycle with errors.ts.
export type LlmThrownClassification =
  | {
      // A deterministic provider 4xx — bad key, unknown model, invalid schema. Never retried.
      kind: 'deterministic';
      error: import('./errors').LlmError;
    }
  | {
      // Transport / timeout / 5xx / 429 — the failures the circuit breaker counts.
      kind: 'availability';
      error: import('./errors').LlmError;
      // False for a full timeout (no budget left for a second attempt) and for a `retry-after`
      // above the cap (we never park a request behind a long provider cooldown).
      retryable: boolean;
      // The wait before the single retry; when absent the client's own jittered backoff is used.
      delayMs?: number;
      // True only when `delayMs` came from a provider `retry-after` header, in which case the wait
      // extends the total call budget instead of consuming it.
      providerDirected: boolean;
    };
