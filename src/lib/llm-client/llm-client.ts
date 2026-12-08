import OpenAI from 'openai';
import type {
  Response as OpenAiResponse,
  ResponseCreateParamsNonStreaming,
  ResponseOutputItem,
} from 'openai/resources/responses/responses';
import {inject, injectable} from 'tsyringe';
import {env} from '../config/env';
import {TOKENS} from '../di/tokens';
import type {Logger} from '../logger/logger';
import {toMs} from '../../pkg/utils/time';
import {LlmBreaker} from './breaker';
import {
  LlmBreakerOpenError,
  LlmError,
  llmMisconfigured,
  llmOutputInvalid,
  llmRateLimited,
  llmUnavailable,
} from './errors';
import {toSafeLogFields} from './sanitize';
import type {
  BreakerSnapshot,
  LlmCallOutcome,
  LlmConversationItem,
  LlmJsonRequest,
  LlmThrownClassification,
  LlmToolCall,
  LlmToolOutcome,
  LlmToolRequest,
  LlmUsage,
} from './types';

// The ONLY file in the repo that imports `openai` (ai spec §4, ADR 0010). It exposes one method,
// returns typed outcomes, and never lets a provider object, provider message, or prompt text escape
// — which is what makes the module liftable into a separate AI service later without touching Care.
//
// Sibling of lib/identity-client: injectable, DI token, bounded timeout, bounded retry with jitter,
// an explicit per-case failure policy, correlation-id propagation, PII-free logging. The one thing
// it adds is the error SANITIZER (sanitize.ts): unlike Identity's, an OpenAI SDK error can embed the
// serialized request body — i.e. the patient's complaint — in its `message`, so no provider error is
// ever stringified here.

// Hard cap on the body we will even consider parsing. Applied at extraction here AND again in the
// module's parse step (ai spec §4.3, §6.2) — both boundaries, deliberately.
const MAX_OUTPUT_CHARS = 8192;

// Extra wall-clock allowance beyond the per-attempt deadline, so the whole call (including one
// backoff + a fast second attempt) stays bounded at ~= OPENAI_TIMEOUT_MS + 1s.
const RETRY_BUDGET_MS = toMs(1, 's');

// Single bounded retry: 250ms + jitter(0..150ms). No inline ms math elsewhere (CLAUDE.md §8).
const BACKOFF_BASE_MS = 250;
const BACKOFF_JITTER_MS = 150;

// A provider `retry-after` above this is NOT waited out — we never park a request behind a
// multi-minute provider cooldown; the caller gets a clean 503 instead.
const RETRY_AFTER_CAP_MS = toMs(2, 's');

// The smallest remaining budget worth starting a second attempt with.
const MIN_ATTEMPT_BUDGET_MS = 250;

@injectable()
export class LlmClient {
  // Constructed LAZILY on first call, so a deployment with AI_ENABLED=false never instantiates the
  // SDK (and never needs a key).
  private sdk: OpenAI | null = null;
  private readonly breaker = new LlmBreaker();

  constructor(@inject(TOKENS.Logger) private readonly logger: Logger) {}

  // The single STRUCTURED-OUTPUT provider call. Returns a discriminated outcome for the three
  // things the provider can legitimately produce (ok / refused / incomplete) and THROWS an LlmError
  // for transport, config and breaker failures. Never throws a raw SDK error.
  async createJson(req: LlmJsonRequest): Promise<LlmCallOutcome> {
    const {response, usage, latencyMs} = await this.call(
      {
        // TRUSTED channel — the system prompt. User text can never occupy it.
        instructions: req.instructions,
        // UNTRUSTED, sentinel-delimited patient data.
        input: req.input,
        max_output_tokens: req.maxOutputTokens,
        text: {
          format: {
            type: 'json_schema',
            name: req.schemaName,
            schema: req.schema as Record<string, unknown>,
            // The model has NO free-text output channel (ai spec §5.4, §5.5).
            strict: true,
          },
        },
        // Deliberately absent: tools — this surface has no tool channel to hijack.
      },
      req,
    );
    return this.toOutcome(response, usage, latencyMs, req.correlationId);
  }

  // The TOOL-CALLING provider call (docs/booking-agent/spec.md §4). ONE round trip, not a loop: the
  // caller owns the loop, because only the caller knows how to execute a tool, how many rounds it
  // will allow, and how to charge them against a token reservation. Keeping the loop OUT of the
  // client is what keeps the client capability-free and the round cap auditable in one place.
  //
  // Shares every guarantee of `createJson` — they run the same `call()` below.
  async createWithTools(req: LlmToolRequest): Promise<LlmToolOutcome> {
    const {response, usage, latencyMs} = await this.call(
      {
        instructions: req.instructions,
        // The conversation so far. Every item is mapped explicitly below — a caller can never hand
        // a raw SDK item straight through.
        // The cast is the SEAM: `toProviderItem` builds each shape by hand from our own closed
        // union, so the only thing being asserted here is that a hand-built literal matches the
        // SDK's very wide `ResponseInputItem` union — which it cannot narrow structurally.
        input: req.items.map(toProviderItem) as unknown as ResponseCreateParamsNonStreaming['input'],
        max_output_tokens: req.maxOutputTokens,
        tools: req.tools.map((tool) => ({
          type: 'function' as const,
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters as Record<string, unknown>,
          // The provider validates arguments against the schema before calling. The server
          // validates them AGAIN — a provider guarantee is not a security boundary.
          strict: true,
        })),
        // 'auto': the model decides between calling a tool and answering. Never 'required' — a turn
        // that only needs a clarifying question must be able to produce one without a tool call.
        tool_choice: 'auto',
        // NO `text.format` here. Forcing a JSON schema onto a turn that may legitimately end in a
        // tool call (and whose final answer is prose the patient reads) would fight the tool
        // channel; the reply is bounded and validated by the caller instead.
      },
      req,
    );
    return this.toToolOutcome(response, usage, latencyMs, req.correlationId);
  }

  // THE ONE RETRY LOOP. Both public methods funnel through it, so the breaker, the deadline
  // arithmetic, the accumulate-usage-across-attempts rule and the error classification exist
  // exactly once. It returns the raw provider response plus the accumulated usage; mapping the
  // response to an outcome is each caller's own concern.
  private async call(
    body: Omit<ResponseCreateParamsNonStreaming, 'model' | 'store' | 'user' | 'stream'>,
    req: {maxOutputTokens: number; userHash: string; correlationId?: string; timeoutMs?: number},
  ): Promise<{response: OpenAiResponse; usage: LlmUsage; latencyMs: number}> {
    if (!(await this.breaker.allow())) {
      throw LlmBreakerOpenError;
    }

    // `deadline` is the total call budget. An honored provider `retry-after` EXTENDS it by exactly
    // the amount waited: that pause is provider-instructed backpressure, not our own latency, and
    // charging it against our slack would make the spec's "honor retry-after once" rule
    // unreachable. Our own backoff is never granted such an extension.
    const callTimeoutMs = req.timeoutMs ?? env.openai.timeoutMs;
    let deadline = Date.now() + callTimeoutMs + RETRY_BUDGET_MS;
    let attempt = 0;
    // Provider spend ACCUMULATED ACROSS ATTEMPTS. A retried attempt is not a free attempt: a
    // `status:'failed'` response can report hundreds of tokens and the provider bills them, so
    // reporting only the LAST attempt's usage would under-count real spend — the unsafe direction
    // for the budget guarantee (ai spec rule 6, ADR 0012). Every outcome and every error thrown
    // below carries this total, never a single attempt's.
    let spent: LlmUsage = ZERO_USAGE;

    for (;;) {
      const startedAt = Date.now();
      const attemptTimeoutMs = Math.max(
        MIN_ATTEMPT_BUDGET_MS,
        Math.min(callTimeoutMs, deadline - startedAt),
      );

      let response: OpenAiResponse;
      try {
        response = await this.client().responses.create(
          {
            ...body,
            model: env.openai.model,
            // The provider retains NO copy of the complaint (ai spec §10.3, ADR 0011).
            store: false,
            // sha256(userId) — an abuse signal, never an identifier.
            user: req.userHash,
            // Deliberately absent: previous_response_id (no cross-user context bleed by
            // construction — conversation state is OURS, in Redis, bound to a user), stream,
            // temperature/top_p (several current models reject them; the schema and the server-side
            // grounding checks — not sampling — constrain output).
          },
          {timeout: attemptTimeoutMs},
        );
      } catch (err) {
        const decision = this.classifyThrown(err, req.correlationId);
        if (decision.kind === 'deterministic') {
          this.breaker.onNeutral();
          throw withSpent(decision.error, spent);
        }
        // Availability failure. A TIMEOUT is never retried: it consumed the per-attempt deadline by
        // definition, so there is no budget left for a full second attempt (ai spec §4.4).
        const delay = decision.delayMs ?? this.backoffMs();
        if (attempt === 0 && decision.retryable && this.canRetry(deadline, delay)) {
          if (decision.providerDirected) deadline += delay;
          attempt += 1;
          await this.sleep(delay, req.correlationId);
          continue;
        }
        await this.breaker.onAvailabilityFailure();
        throw withSpent(decision.error, spent);
      }

      const latencyMs = Date.now() - startedAt;
      // Accumulate BEFORE any branch below can `continue` or throw, so no attempt's tokens are lost.
      spent = addUsage(spent, this.toUsage(response));
      const usage = spent;

      // `status === 'failed'` / an `error` object is an availability failure like a 5xx: the
      // provider accepted the request and then could not produce a response.
      if (response.status === 'failed' || response.error) {
        const delay = this.backoffMs();
        if (attempt === 0 && this.canRetry(deadline, delay)) {
          attempt += 1;
          await this.sleep(delay, req.correlationId);
          continue;
        }
        await this.breaker.onAvailabilityFailure();
        this.logger.error('LLM response failed', {
          provider: 'openai',
          responseId: response.id,
          correlationId: req.correlationId,
          latencyMs,
        });
        throw llmUnavailable({usage});
      }

      // The provider answered. Every branch below is a HEALTHY provider, so the breaker closes
      // before the CALLER decides whether the CONTENT is usable.
      await this.breaker.onSuccess();
      return {response, usage, latencyMs};
    }
  }

  // Ops/read-only: breaker state for the runbook + logs. Never wired into /api/health — AI
  // availability is not readiness (ai spec §13.3).
  breakerState(): BreakerSnapshot {
    return this.breaker.snapshot();
  }

  // Read-only pre-check for the caller: is the breaker open right now? Consults the cross-instance
  // mirror but consumes no half-open probe slot, so the service can short-circuit BEFORE reserving
  // tokens — an open breaker must never touch the budget (ai spec §7.3).
  async isBreakerOpen(): Promise<boolean> {
    return this.breaker.isOpen();
  }

  // --- Outcome mapping (ai spec §4.3, binding) --------------------------------------------

  private toOutcome(
    response: OpenAiResponse,
    usage: LlmUsage,
    latencyMs: number,
    correlationId?: string,
  ): LlmCallOutcome {
    const base = {usage, model: response.model, responseId: response.id, latencyMs};

    // A REFUSAL is checked first so it can never be mistaken for parseable content. The refusal
    // message is DISCARDED — it can echo the user's own words back (ai spec §4.3).
    if (this.hasRefusal(response)) {
      return {kind: 'refused', reason: 'model_refusal', ...base};
    }

    if (response.status === 'incomplete') {
      const reason = response.incomplete_details?.reason;
      if (reason === 'content_filter') {
        return {kind: 'refused', reason: 'content_filter', ...base};
      }
      // HARD failure. The text is NEVER parsed: a truncated JSON body is either unparseable or,
      // worse, parseable-but-truncated (a symptom array cut mid-way). Neither may be stored or
      // returned (ai spec §4.3, rule 10).
      return {kind: 'incomplete', reason: reason ?? 'unknown', ...base};
    }

    if (response.status !== 'completed') {
      // 'queued' / 'in_progress' / 'cancelled' — impossible for a non-streaming, non-background
      // call, so treat an unexpected state as an availability problem rather than guessing.
      this.logger.warn('LLM response in an unexpected state', {
        provider: 'openai',
        responseId: response.id,
        responseStatus: response.status ?? 'unknown',
        correlationId,
        latencyMs,
      });
      throw llmUnavailable({usage});
    }

    const text = this.extractText(response);
    if (text === null || text.length === 0 || text.length > MAX_OUTPUT_CHARS) {
      // Counters only — never the text itself, not even truncated.
      this.logger.warn('LLM output unusable at extraction', {
        provider: 'openai',
        responseId: response.id,
        outputChars: text?.length ?? 0,
        maxOutputChars: MAX_OUTPUT_CHARS,
        correlationId,
        latencyMs,
      });
      throw llmOutputInvalid({usage});
    }

    return {kind: 'ok', text, ...base};
  }

  // Map a tool-calling response (docs/booking-agent/spec.md §4.3). Guard order matches `toOutcome`
  // deliberately: refusal, then incomplete, then unexpected state — a refused or truncated turn must
  // never be mistaken for "the model chose to answer with no tools".
  private toToolOutcome(
    response: OpenAiResponse,
    usage: LlmUsage,
    latencyMs: number,
    correlationId?: string,
  ): LlmToolOutcome {
    const base = {usage, model: response.model, responseId: response.id, latencyMs};

    if (this.hasRefusal(response)) {
      return {kind: 'refused', reason: 'model_refusal', ...base};
    }

    if (response.status === 'incomplete') {
      const reason = response.incomplete_details?.reason;
      if (reason === 'content_filter') {
        return {kind: 'refused', reason: 'content_filter', ...base};
      }
      // A truncated turn is a HARD failure even when it contains a complete-looking tool call: the
      // model may have been mid-way through a second call that we would silently never execute.
      return {kind: 'incomplete', reason: reason ?? 'unknown', ...base};
    }

    if (response.status !== 'completed') {
      this.logger.warn('LLM tool response in an unexpected state', {
        provider: 'openai',
        responseId: response.id,
        responseStatus: response.status ?? 'unknown',
        correlationId,
        latencyMs,
      });
      throw llmUnavailable({usage});
    }

    // TOOL CALLS WIN over any text in the same response. A model that both narrates and calls a
    // tool is still mid-turn; returning its text would end the loop early and drop the call.
    const calls: LlmToolCall[] = [];
    for (const item of response.output ?? []) {
      const fn = item as {type?: string; call_id?: unknown; name?: unknown; arguments?: unknown};
      if (fn.type !== 'function_call') continue;
      if (typeof fn.call_id !== 'string' || typeof fn.name !== 'string') continue;
      calls.push({
        callId: fn.call_id,
        name: fn.name,
        // Raw provider text, capped at extraction exactly like `output_text`. Parsing is the
        // CALLER's job; an oversize argument blob is truncated to '' so the caller's JSON.parse
        // fails cleanly into a tool error rather than the caller reasoning over half an object.
        argumentsJson:
          typeof fn.arguments === 'string' && fn.arguments.length <= MAX_OUTPUT_CHARS
            ? fn.arguments
            : '',
      });
    }
    if (calls.length > 0) return {kind: 'tool_calls', calls, ...base};

    const text = this.extractText(response);
    if (text === null || text.length === 0 || text.length > MAX_OUTPUT_CHARS) {
      this.logger.warn('LLM tool turn produced neither a tool call nor usable text', {
        provider: 'openai',
        responseId: response.id,
        outputChars: text?.length ?? 0,
        maxOutputChars: MAX_OUTPUT_CHARS,
        correlationId,
        latencyMs,
      });
      throw llmOutputInvalid({usage});
    }
    return {kind: 'text', text, ...base};
  }

  private hasRefusal(response: OpenAiResponse): boolean {
    return (response.output ?? []).some((item) => this.contentOf(item).some((p) => p.type === 'refusal'));
  }

  // Concatenate the `output_text` parts of the assistant message(s). Falls back to the SDK's
  // `output_text` convenience field when the item shapes are unfamiliar.
  private extractText(response: OpenAiResponse): string | null {
    const parts: string[] = [];
    for (const item of response.output ?? []) {
      for (const part of this.contentOf(item)) {
        if (part.type === 'output_text' && typeof part.text === 'string') parts.push(part.text);
      }
    }
    if (parts.length > 0) return parts.join('');
    return typeof response.output_text === 'string' && response.output_text.length > 0
      ? response.output_text
      : null;
  }

  private contentOf(item: ResponseOutputItem): Array<{type: string; text?: string}> {
    const content = (item as {content?: unknown}).content;
    if (!Array.isArray(content)) return [];
    return content.filter(
      (part): part is {type: string; text?: string} =>
        typeof part === 'object' && part !== null && typeof (part as {type?: unknown}).type === 'string',
    );
  }

  // The provider's own numbers. `total_tokens` is the reconcile figure — with prompt caching it
  // diverges from input+output, and it is the total actually charged. Falls back to the sum when
  // the provider omits it.
  private toUsage(response: OpenAiResponse): LlmUsage {
    const inputTokens = Math.max(0, Math.trunc(response.usage?.input_tokens ?? 0));
    const outputTokens = Math.max(0, Math.trunc(response.usage?.output_tokens ?? 0));
    const reported = response.usage?.total_tokens;
    const totalTokens =
      typeof reported === 'number' && reported > 0
        ? Math.trunc(reported)
        : inputTokens + outputTokens;
    return {inputTokens, outputTokens, totalTokens};
  }

  // --- Thrown-error classification ---------------------------------------------------------

  // Map a thrown SDK error to (a) an LlmError with a FIXED message and (b) whether it is
  // retryable. The raw error is logged ONLY through the sanitizer and never re-thrown.
  private classifyThrown(err: unknown, correlationId?: string): LlmThrownClassification {
    const safe = toSafeLogFields(err);
    const status = safe.providerStatus;

    // 429 — honor `retry-after` ONCE if it is within the cap, else fail immediately rather than
    // parking the request behind a multi-minute provider cooldown.
    if (status === 429) {
      const retryAfterMs = safe.retryAfterMs;
      if (retryAfterMs !== undefined && retryAfterMs > RETRY_AFTER_CAP_MS) {
        this.logger.warn('LLM rate limited with a retry-after above the cap', {
          ...safe,
          retryAfterCapMs: RETRY_AFTER_CAP_MS,
          correlationId,
        });
        return {
          kind: 'availability',
          error: llmRateLimited({retryAfterMs}),
          retryable: false,
          providerDirected: false,
        };
      }
      this.logger.warn('LLM rate limited', {...safe, correlationId});
      return {
        kind: 'availability',
        error: llmRateLimited(retryAfterMs !== undefined ? {retryAfterMs} : {}),
        retryable: true,
        ...(retryAfterMs !== undefined
          ? {delayMs: retryAfterMs, providerDirected: true}
          : {providerDirected: false}),
      };
    }

    // Deterministic provider rejection: bad key, unknown model, invalid schema. NEVER retried;
    // logged at ERROR level because only ops can fix it.
    if (status !== undefined && status >= 400 && status < 500) {
      this.logger.error('LLM provider rejected the request (configuration/schema)', {
        ...safe,
        correlationId,
      });
      return {kind: 'deterministic', error: llmMisconfigured()};
    }

    // Everything else — transport error, abort/timeout, 5xx — is an availability failure. A full
    // timeout is NOT retryable: it already spent the per-attempt deadline.
    const isTimeout = this.isTimeoutError(err, safe.errName);
    this.logger.warn('LLM call failed (availability)', {...safe, isTimeout, correlationId});
    return {
      kind: 'availability',
      error: llmUnavailable(),
      retryable: !isTimeout,
      providerDirected: false,
    };
  }

  private isTimeoutError(err: unknown, errName: string): boolean {
    if (errName === 'APIConnectionTimeoutError' || errName === 'APIUserAbortError') return true;
    // An AbortError surfaces as a DOMException-like with name 'AbortError' / 'TimeoutError'.
    const name = (err as {name?: unknown})?.name;
    return name === 'AbortError' || name === 'TimeoutError';
  }

  // --- Retry plumbing -----------------------------------------------------------------------

  private canRetry(deadline: number, delayMs: number): boolean {
    return deadline - (Date.now() + delayMs) >= MIN_ATTEMPT_BUDGET_MS;
  }

  private backoffMs(): number {
    return BACKOFF_BASE_MS + Math.floor(Math.random() * BACKOFF_JITTER_MS);
  }

  private sleep(ms: number, correlationId?: string): Promise<void> {
    this.logger.warn('LLM call transient failure — retrying once', {
      provider: 'openai',
      delayMs: ms,
      correlationId,
    });
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // --- SDK construction ---------------------------------------------------------------------

  // `maxRetries: 0` is MANDATORY: this client owns the retry policy, so a hidden SDK retry storm
  // can never silently multiply spend behind the token budget's back.
  private client(): OpenAI {
    this.sdk ??= new OpenAI({
      apiKey: env.openai.key,
      baseURL: env.openai.baseUrl,
      timeout: env.openai.timeoutMs,
      maxRetries: 0,
    });
    return this.sdk;
  }
}

// --- Conversation-item mapping --------------------------------------------------------------

// Translate OUR conversation item into the provider's wire shape. Exhaustive by construction — a
// new item kind fails to compile rather than being silently dropped from a turn's history.
function toProviderItem(item: LlmConversationItem): Record<string, unknown> {
  switch (item.kind) {
    case 'user':
      return {role: 'user', content: item.text};
    case 'assistant':
      return {role: 'assistant', content: item.text};
    case 'tool_call':
      return {
        type: 'function_call',
        call_id: item.callId,
        name: item.name,
        arguments: item.argumentsJson,
      };
    case 'tool_result':
      return {type: 'function_call_output', call_id: item.callId, output: item.outputJson};
  }
}

// --- Usage accumulation -------------------------------------------------------------------

const ZERO_USAGE: LlmUsage = {inputTokens: 0, outputTokens: 0, totalTokens: 0};

// Sum two attempts' provider-reported usage. Pure — returns a NEW object, so an outcome that has
// already been handed out can never be mutated by a later attempt.
function addUsage(a: LlmUsage, b: LlmUsage): LlmUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

// Attach the accumulated spend to an error raised on a LATER attempt. Without this, a first attempt
// that reported tokens and then failed would have its spend silently dropped when the retry throws
// — the spend guard would refund the whole reservation and the daily counter would drift down.
// A fixed error message is preserved verbatim (no interpolation ever happens here).
function withSpent(error: LlmError, spent: LlmUsage): LlmError {
  if (spent.totalTokens === 0 && spent.inputTokens === 0 && spent.outputTokens === 0) return error;
  if (error.usage) return error;
  return new LlmError(error.code, error.statusCode, error.message, {
    usage: spent,
    ...(error.retryAfterMs !== undefined ? {retryAfterMs: error.retryAfterMs} : {}),
  });
}

export {MAX_OUTPUT_CHARS, RETRY_AFTER_CAP_MS};
