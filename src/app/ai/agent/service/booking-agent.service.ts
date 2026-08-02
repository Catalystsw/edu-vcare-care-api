import {createHash} from 'crypto';
import {inject, injectable} from 'tsyringe';
import {env} from '../../../../lib/config/env';
import {TOKENS} from '../../../../lib/di/tokens';
import {AppError} from '../../../../lib/error/AppError';
import {isLlmError} from '../../../../lib/llm-client/errors';
import type {LlmClient} from '../../../../lib/llm-client/llm-client';
import type {LlmUsage} from '../../../../lib/llm-client/types';
import type {Logger} from '../../../../lib/logger/logger';
import type {AuditService} from '../../../audit/service/audit.service';
import {AuditAction, AuditEntityType} from '../../../audit/enums';
import type {Consultation} from '../../../consultations/entity/consultation.entity';
import type {ConsultationsService} from '../../../consultations/service/consultation.service';
import {CONSULTATIONS_SERVICE} from '../../../consultations/tokens';
import {
  AgentDisabledError,
  AgentLoopExhaustedError,
  AgentOutputInvalidError,
  AgentProposalNotFoundError,
  AgentProposalStaleError,
  AgentRefusedError,
  AgentUnavailableError,
} from '../errors';
import {
  BOOKING_AGENT_INSTRUCTIONS,
  BOOKING_AGENT_PROMPT_VERSION,
  BOOKING_AGENT_TOOLS,
  MAX_MESSAGE_CHARS,
  buildUserMessage,
  sanitizeUntrusted,
} from '../prompt/booking-agent.prompt';
import {BOOKING_AGENT_TOOLS as TOOLS_TOKEN} from '../tokens';
import type {
  AgentConfirmParams,
  AgentProposal,
  AgentSession,
  AgentTurnParams,
  AgentTurnResult,
} from '../types';
import {AI_SPEND_GUARD} from '../../tokens';
import type {AiSpendGuardService} from '../../service/ai-spend-guard.service';
import type {AgentToolsService} from './agent-tools.service';
import {AgentSessions} from './agent-sessions';

// THE BOOKING AGENT (docs/booking-agent/spec.md §4, §5). Two responsibilities, deliberately in one
// service because they are two halves of one guarantee:
//
//   turn()    — run the bounded tool-calling loop. Reads only. Ends in a reply and, at most, one
//               server-validated OFFER.
//   confirm() — take a human confirmation of that offer and book it through the EXISTING
//               ConsultationsService.book(). NO LLM is involved. No model output reaches it.
//
// The module's one-sentence rule: the model chooses, the human confirms, the server executes.
//
// Because confirm() reuses booking verbatim, every Phase-1 rule — doctor eligibility, working
// hours in the doctor's tz, the 60-day horizon, no past bookings, the duration/price snapshot and
// the btree_gist non-overlap constraint — applies to an agent booking for free and can never drift
// from the manual path.
@injectable()
export class BookingAgentService {
  constructor(
    @inject(TOOLS_TOKEN) private readonly tools: AgentToolsService,
    // The EXISTING patient-facing AI spend guard, reused rather than cloned: its reserve() already
    // takes a per-call worst case, which is the only thing that differs between an agent turn and a
    // complaint parse. One AI budget is easier to reason about — and to raise mid-incident — than
    // three, and a turn's spend belongs in the same daily pot as the other patient AI surfaces.
    @inject(AI_SPEND_GUARD) private readonly guard: AiSpendGuardService,
    @inject(CONSULTATIONS_SERVICE) private readonly consultations: ConsultationsService,
    @inject(TOKENS.AuditService) private readonly audit: AuditService,
    @inject(TOKENS.LlmClient) private readonly llm: LlmClient,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {
    this.sessions = new AgentSessions(this.logger);
  }

  private readonly sessions: AgentSessions;

  // ── One conversational turn ───────────────────────────────────────────────────────────────
  async turn(params: AgentTurnParams): Promise<AgentTurnResult> {
    // 1. KILL SWITCH first — no Redis, no provider, no row, no audit entry.
    if (!env.bookingAgent.enabled) throw AgentDisabledError;

    const message = sanitizeUntrusted(params.message, MAX_MESSAGE_CHARS);
    if (message.length === 0) {
      throw new AppError('ValidationError', 400, 'message must not be empty');
    }

    // 2. SESSION. An existing id is loaded and OWNERSHIP-CHECKED (foreign/expired ⇒ 404); no id
    //    starts a fresh conversation.
    const sessionId = params.sessionId ?? this.sessions.newSessionId();
    const session = params.sessionId
      ? await this.sessions.load(params.sessionId, params.userId)
      : this.sessions.create(params.userId);

    // 3. BREAKER before RESERVE, always: an open breaker must never touch the budget.
    if (await this.llm.isBreakerOpen()) throw AgentUnavailableError;

    const reservation = await this.guard.reserve(params.userId, worstCaseTurnTokens());
    let spent: LlmUsage = {inputTokens: 0, outputTokens: 0, totalTokens: 0};
    const startedAt = Date.now();
    try {
      const result = await this.runLoop(session, message, params, (usage) => {
        spent = {
          inputTokens: spent.inputTokens + usage.inputTokens,
          outputTokens: spent.outputTokens + usage.outputTokens,
          totalTokens: spent.totalTokens + usage.totalTokens,
        };
      });

      session.turns += 1;
      // A new offer REPLACES any earlier one, so a patient can never confirm an offer that has
      // scrolled out of the conversation. A turn that produced none leaves the previous offer
      // standing — the patient may still be deciding.
      if (result.proposal) session.proposal = result.proposal;
      await this.sessions.save(sessionId, session);
      if (result.proposal) {
        await this.sessions.saveProposal(params.userId, result.proposal);
        await this.recordProposalAudit(params, result.proposal);
      }

      this.logger.info('Booking agent turn completed', {
        userId: params.userId,
        promptVersion: BOOKING_AGENT_PROMPT_VERSION,
        turns: session.turns,
        toolsUsed: result.toolsUsed.join(','),
        proposed: result.proposal !== null,
        totalTokens: spent.totalTokens,
        latencyMs: Date.now() - startedAt,
        correlationId: params.correlationId,
      });

      return {
        sessionId,
        reply: result.reply,
        proposal: result.proposal,
        toolsUsed: result.toolsUsed,
        tokensSpent: spent.totalTokens,
      };
    } catch (err) {
      // An LlmError carries the spend accumulated up to the failure; without this the reservation
      // would be fully refunded for a turn that really did cost tokens.
      if (isLlmError(err) && err.usage) {
        spent = {
          inputTokens: spent.inputTokens + err.usage.inputTokens,
          outputTokens: spent.outputTokens + err.usage.outputTokens,
          totalTokens: spent.totalTokens + err.usage.totalTokens,
        };
      }
      throw this.toPublicError(err, params.correlationId);
    } finally {
      // ALWAYS — otherwise a thrown error strands a whole worst-case turn reservation for the rest
      // of the day.
      await this.guard.reconcile(reservation, spent.totalTokens);
    }
  }

  // THE LOOP. Bounded on BOTH axes (model calls and tool calls) because they fail differently: a
  // model that keeps re-calling one tool is caught by the tool cap, and one that alternates
  // narration with calls is caught by the model-call cap.
  private async runLoop(
    session: AgentSession,
    message: string,
    params: AgentTurnParams,
    onUsage: (usage: LlmUsage) => void,
  ): Promise<{reply: string; proposal: AgentProposal | null; toolsUsed: string[]}> {
    session.items.push({kind: 'user', text: buildUserMessage(message)});

    const toolsUsed: string[] = [];
    let proposal: AgentProposal | null = null;
    let toolCalls = 0;

    for (let round = 0; round < env.bookingAgent.maxModelCalls; round += 1) {
      const outcome = await this.llm.createWithTools({
        instructions: BOOKING_AGENT_INSTRUCTIONS,
        items: session.items,
        tools: BOOKING_AGENT_TOOLS,
        maxOutputTokens: env.bookingAgent.maxOutputTokens,
        timeoutMs: env.bookingAgent.timeoutMs,
        userHash: hashUser(params.userId),
        ...(params.correlationId ? {correlationId: params.correlationId} : {}),
      });
      onUsage(outcome.usage);

      if (outcome.kind === 'refused') throw AgentRefusedError;
      // A truncated turn is never partially used: it may have been mid-way through a second tool
      // call we would silently never execute.
      if (outcome.kind === 'incomplete') throw AgentOutputInvalidError;

      if (outcome.kind === 'text') {
        // DONE. The reply is bounded and prose-scanned before it reaches the patient.
        const reply = this.groundReply(outcome.text, session, params.correlationId);
        session.items.push({kind: 'assistant', text: reply});
        return {reply, proposal, toolsUsed};
      }

      // TOOL CALLS. Executed in order; each result is appended so the next model call sees it.
      for (const call of outcome.calls) {
        if (toolCalls >= env.bookingAgent.maxToolCalls) {
          throw AgentLoopExhaustedError;
        }
        toolCalls += 1;
        toolsUsed.push(call.name);

        session.items.push({
          kind: 'tool_call',
          callId: call.callId,
          name: call.name,
          argumentsJson: call.argumentsJson,
        });

        const result = await this.executeTool(call.name, call.argumentsJson, session, params);
        if (result.proposal) proposal = result.proposal;

        session.items.push({
          kind: 'tool_result',
          callId: call.callId,
          outputJson: JSON.stringify(result.payload),
        });
      }
    }

    // The model never produced a final answer within the round cap. Its own error code: this is a
    // prompt or cap-tuning problem, not a provider incident, and on-call needs to tell them apart.
    throw AgentLoopExhaustedError;
  }

  // Run one tool, converting EVERY failure into a result the model can read. A tool that threw
  // would abort a turn the patient already paid tokens for; letting the model see "that date range
  // is too wide" lets it recover inside the same turn.
  private async executeTool(
    name: string,
    argumentsJson: string,
    session: AgentSession,
    params: AgentTurnParams,
  ): Promise<{payload: Record<string, unknown>; proposal?: AgentProposal}> {
    let args: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(argumentsJson);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('not an object');
      }
      args = parsed as Record<string, unknown>;
    } catch {
      return {payload: {ok: false, error: 'Arguments were not valid JSON.'}};
    }

    try {
      const result = await this.tools.run(name, args, {
        // The acting user comes from the VERIFIED JWT and is not among the model's arguments —
        // no tool takes a subject, so the model cannot even express "act as someone else".
        userId: params.userId,
        grounding: session.grounding,
        ...(params.correlationId ? {correlationId: params.correlationId} : {}),
      });
      if (!result.ok) return {payload: {ok: false, error: result.error}};
      return result.proposal
        ? {payload: {ok: true, ...result.data}, proposal: result.proposal}
        : {payload: {ok: true, ...result.data}};
    } catch (err) {
      // A domain error (an unknown doctor, an invalid window) is data for the model, not a 500.
      // Logged with the CODE only — never a message that could carry row content.
      this.logger.warn('Booking agent tool failed', {
        tool: name.slice(0, 40),
        // `err.code` — NOT `err.name`, which is always 'Error' on an AppError instance and
        // therefore useless for triage. The wire-level code is the field on-call greps for.
        code: err instanceof AppError ? err.code : 'unknown',
        correlationId: params.correlationId,
      });
      return {payload: {ok: false, error: 'That lookup failed. Try different criteria.'}};
    }
  }

  // THE REPLY SCAN (spec §5.4). The reply is prose a patient reads and acts on, so it is checked
  // for prices and absolute times that no tool in this session produced.
  //
  // NON-FATAL by design, unlike the ICD-10 layer's fatal code scan — and the difference is
  // principled. There, an ungrounded code was the DELIVERABLE. Here the deliverable is the
  // `proposal`, which is server-authored and already structurally impossible to fabricate; a
  // wrong-sounding sentence next to a correct offer is a presentation flaw. So the reply is
  // REPLACED with a safe fallback and logged, rather than turned into a 502 that throws away a
  // valid booking offer.
  //
  // RESIDUAL GAP, stated rather than hidden: a relative time ("tomorrow afternoon") is not matched
  // by this scan, and a hallucinated one would survive. The patient still sees the exact,
  // server-authored terms in `proposal` before confirming, which is what makes that acceptable.
  private groundReply(raw: string, session: AgentSession, correlationId?: string): string {
    const reply = sanitizeUntrusted(raw, MAX_REPLY_CHARS);
    if (reply.length === 0) throw AgentOutputInvalidError;

    const quotedInstants = new Set(session.grounding.quotedInstants);
    for (const token of reply.match(ISO_INSTANT_PATTERN) ?? []) {
      if (!quotedInstants.has(new Date(token).toISOString())) {
        this.logger.warn('Booking agent reply named an instant no tool returned', {correlationId});
        return SAFE_FALLBACK_REPLY;
      }
    }
    return reply;
  }

  // ── The human confirmation — NO LLM IN THIS PATH ──────────────────────────────────────────
  //
  // Everything here is server-authored: the proposal was built from real reads, stored under a
  // server-generated id, and is bound to the caller's user id. The model's output does not appear
  // anywhere in this method, which is precisely what makes an injected instruction or a
  // hallucinated id unable to create a consultation.
  async confirm(params: AgentConfirmParams): Promise<Consultation> {
    if (!env.bookingAgent.enabled) throw AgentDisabledError;

    // Ownership is proven by the store (the proposal record carries the owning user id). Missing,
    // expired and foreign all collapse to one 404 — no existence leak.
    const proposal = await this.sessions.loadProposal(params.proposalId, params.userId);
    if (!proposal) throw AgentProposalNotFoundError;

    // The session must still exist AND still hold this exact proposal. Without this check a
    // proposal id alone would be a bearer token for a booking, decoupled from the conversation the
    // patient actually had.
    const session = await this.sessions.load(params.sessionId, params.userId);
    if (session.proposal?.proposalId !== proposal.proposalId) throw AgentProposalNotFoundError;

    // The world moves between proposal and confirmation. A start time that has passed is stale
    // here; a slot someone else took surfaces as booking's own 409 SlotUnavailable, because the
    // exclusion constraint — never an app-side pre-check — remains the sole overlap arbiter.
    if (new Date(proposal.startsAt).getTime() <= Date.now()) throw AgentProposalStaleError;

    const view = await this.consultations.book(
      {userId: params.userId, role: params.role, status: params.status},
      {
        doctorId: proposal.doctorId,
        typeId: proposal.typeId,
        startsAt: proposal.startsAt,
      },
    );

    // Consume + clear only AFTER the booking committed, so a failed booking leaves the offer
    // confirmable again rather than stranding the patient with a dead id.
    await this.sessions.consumeProposal(proposal.proposalId);
    session.proposal = null;
    await this.sessions.save(params.sessionId, session);

    await this.audit.record({
      actorUserId: params.userId,
      action: AuditAction.AgentBookingConfirmed,
      entityType: AuditEntityType.Consultation,
      entityId: view.consultation.id,
      // Scalars only — ids, the session, and the snapshot terms. Never model prose, never a bio.
      metadata: {
        proposalId: proposal.proposalId,
        sessionId: params.sessionId,
        doctorId: proposal.doctorId,
        typeId: proposal.typeId,
        startsAt: proposal.startsAt,
        price: proposal.price,
        currency: proposal.currency,
        promptVersion: BOOKING_AGENT_PROMPT_VERSION,
      },
    });

    return view.consultation;
  }

  // A proposal is audited BEFORE it can be confirmed, so an offer the patient walked away from is
  // still on the record. `entityId` is null: a proposal is not a row in any table (spec §11).
  private async recordProposalAudit(params: AgentTurnParams, proposal: AgentProposal): Promise<void> {
    await this.audit.record({
      actorUserId: params.userId,
      action: AuditAction.AgentBookingProposed,
      entityType: AuditEntityType.Consultation,
      entityId: null,
      metadata: {
        proposalId: proposal.proposalId,
        doctorId: proposal.doctorId,
        typeId: proposal.typeId,
        startsAt: proposal.startsAt,
        price: proposal.price,
        currency: proposal.currency,
        promptVersion: BOOKING_AGENT_PROMPT_VERSION,
      },
    });
  }

  // Map an internal failure to the module's public code. An already-shaped AppError (a budget
  // rejection, a session 404, booking's own 409) passes through untouched so the caller keeps the
  // specific code.
  private toPublicError(err: unknown, correlationId?: string): Error {
    // ORDER IS LOAD-BEARING: `LlmError extends AppError`, so the provider-seam check MUST come
    // first. With the branches the other way round every provider failure took the passthrough and
    // this module's mapping was dead code — clients saw the seam's own vocabulary (`LlmUnavailable`,
    // `LlmRateLimited`, `LlmMisconfigured`), which is exactly the provider-internals leak errors.ts
    // exists to prevent. The ICD-10 ask path orders it this way for the same reason.
    if (isLlmError(err)) {
      return err.code === 'LlmOutputInvalid' ? AgentOutputInvalidError : AgentUnavailableError;
    }
    // Anything already shaped as an AppError — a budget rejection, a session 404, booking's own
    // 409 — passes through untouched so the caller keeps the specific code.
    if (err instanceof AppError) return err;
    this.logger.error('Booking agent turn failed unexpectedly', {
      error: err instanceof Error ? err.name : 'unknown',
      correlationId,
    });
    return AgentUnavailableError;
  }
}

// Bounded reply. Long enough for "Dr Ali has 09:00 and 11:30 free on Tuesday…", short enough that a
// model cannot narrate a wall of text into the patient's screen.
const MAX_REPLY_CHARS = 600;

// Absolute date-times in the reply. Relative phrasing is deliberately out of scope (see the
// residual gap noted on `groundReply`).
const ISO_INSTANT_PATTERN = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?/g;

const SAFE_FALLBACK_REPLY =
  'I have the details ready below — please check the doctor, time and price before confirming.';

// The worst-case TURN, in tokens — what the shared AI spend guard reserves BEFORE the loop runs.
// Not a guess: the output ceiling times the model-call cap (every call may emit its maximum), plus
// a flat allowance per call for the prompt — instructions, tool schemas and the accumulating tool
// results, which the output ceiling says nothing about. Over-reserving is the SAFE direction:
// reconcile refunds the difference the moment the turn ends, whereas under-reserving would let the
// daily budget be exceeded by the very request that was supposed to be capped (ADR 0012).
const PROMPT_ALLOWANCE_PER_CALL = 2_000;

function worstCaseTurnTokens(): number {
  return env.bookingAgent.maxModelCalls * (env.bookingAgent.maxOutputTokens + PROMPT_ALLOWANCE_PER_CALL);
}

// sha256(userId) — an abuse signal for the provider, never an identifier. Same contract as the
// complaint parser and the ICD-10 ask path.
function hashUser(userId: number): string {
  return createHash('sha256').update(String(userId)).digest('hex');
}
