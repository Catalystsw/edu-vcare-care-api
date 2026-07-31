import {createHash} from 'node:crypto';
import type {Knex} from 'knex';
import {inject, injectable} from 'tsyringe';
import {env} from '../../../lib/config/env';
import {TOKENS} from '../../../lib/di/tokens';
import {db} from '../../../lib/knex/knex';
import type {Logger} from '../../../lib/logger/logger';
import {isLlmError} from '../../../lib/llm-client/errors';
import type {LlmClient} from '../../../lib/llm-client/llm-client';
import type {LlmCallOutcome, LlmUsage} from '../../../lib/llm-client/types';
import {AuditAction, AuditEntityType} from '../../audit/enums';
import type {AuditService} from '../../audit/service/audit.service';
import type {AuditMetadata} from '../../audit/types';
import type {Specialty} from '../../specialties/entity/specialty.entity';
import type {SpecialtiesService} from '../../specialties/service/specialty.service';
import {SPECIALTIES_TOKENS} from '../../specialties/tokens';
import {estimateCostUsd} from '../cost';
import type {AiInference} from '../entity/ai-inference.entity';
import {AiInferenceKind, AiInferenceStatus, AiUrgency} from '../enums';
import {
  AiDisabledError,
  AiOutputInvalidError,
  AiRefusedError,
  AiResponseIncompleteError,
  AiUnavailableError,
} from '../errors';
import type {ComplaintParseRequestDto} from '../dto/complaint-parse-request.dto';
import type {ComplaintParseOutputDto} from '../dto/complaint-parse-output.dto';
import {parseComplaintOutput} from '../parse/parse-output';
import {
  buildComplaintInput,
  buildInstructions,
  catalogLine,
  COMPLAINT_PARSE_PROMPT_VERSION,
  MAX_CATALOG_SLUGS,
} from '../prompt/complaint-parse.prompt';
import {COMPLAINT_PARSE_SCHEMA, COMPLAINT_PARSE_SCHEMA_NAME} from '../prompt/complaint-parse.schema';
import {matchesRedFlagBackstop} from '../red-flag-backstop';
import * as aiRepo from '../repository/ai-inference.repository';
import {AI_SPEND_GUARD} from '../tokens';
import {isMajorityNonAscii} from '../../../pkg/utils/string';
import type {
  AiCaller,
  AiInferenceListQuery,
  AiInputFingerprint,
  AiParseOutcomeSpend,
  ComplaintParseOutput,
  ComplaintParseResult,
  NewAiInference,
  Page,
  ResolvedComplaintParse,
} from '../types';
import type {AiSpendGuardService} from './ai-spend-guard.service';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_SYMPTOMS = 10;
// Rough tokens-per-character for the worst-case reservation. Deliberately pessimistic-cheap: an
// OVER-estimate of the divisor would UNDER-reserve, which is the direction that breaks the budget.
//
// Tokens-per-character is SCRIPT-dependent, so one constant cannot serve both: ~4 chars/token is the
// English rule of thumb, while Arabic (a first-class input here) tokenizes at roughly 2. Using the
// Latin constant for an Arabic complaint reserves about half of what is actually billed, which lets
// the BOUNDARY request push a counter past its cap before `reconcile` corrects it — exactly what
// rule 6 forbids. Each SEGMENT (the complaint, the instructions+catalog) is measured on its own, so
// an Arabic complaint is not diluted by the English system prompt. Over-reserving is the safe
// direction: `reconcile` refunds the difference on the provider's real numbers.
const CHARS_PER_TOKEN_LATIN = 4;
const CHARS_PER_TOKEN_NON_LATIN = 2;
// Residual control characters in a model-authored label (the DTO bounds length, not content).
const LABEL_CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g;

// The AI orchestration core (ai spec §8). Owns the ORDER of operations, which is where nearly all of
// this module's safety lives:
//
//   kill switch → breaker → content-hash cache → RESERVE → provider → validate → allow-list →
//   coherence → escalate-only backstop → (row + audit in ONE transaction) → reconcile in `finally`
//
// Two orderings are load-bearing and must not be "simplified":
//   • RESERVE sits inside the same try/finally as the provider call, AFTER the kill switch, breaker
//     and cache. A reservation made in middleware in front of `idempotency()` is never reconciled
//     when a cached response is replayed, so the daily budget would drift down permanently. Here
//     every reserve has exactly ONE reconcile.
//   • COHERENCE runs before the escalate-only backstop, so `redFlag <=> urgency === 'emergency'`
//     still holds after the backstop (which can only set that coherent pair).
//
// The raw complaint NEVER leaves this request: it is not persisted, not logged, not audited, and not
// interpolated into any error (ADR 0011). Only `inputSha256` and `inputChars` travel.
@injectable()
export class AiService {
  constructor(
    @inject(TOKENS.LlmClient) private readonly llm: LlmClient,
    @inject(AI_SPEND_GUARD) private readonly spend: AiSpendGuardService,
    @inject(SPECIALTIES_TOKENS.SpecialtiesService) private readonly specialties: SpecialtiesService,
    @inject(TOKENS.AuditService) private readonly audit: AuditService,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  // ══════════════════════════════════════════════════════════════════════════════════════════
  // POST /ai/complaint-parses
  // ══════════════════════════════════════════════════════════════════════════════════════════
  async parseComplaint(
    caller: AiCaller,
    dto: ComplaintParseRequestDto,
  ): Promise<ComplaintParseResult> {
    // rule 4 — THE KILL SWITCH PRECEDES EVERYTHING: no Redis access, no provider call, no row, no
    // audit entry. A disabled deployment cannot spend a cent or touch a datastore on this path.
    if (!env.ai.enabled) {
      this.logger.warn('AI parse rejected: feature disabled', {correlationId: caller.correlationId});
      throw AiDisabledError;
    }

    // `dto.text` is ALREADY normalized (the DTO's @Transform ran inside plainToInstance), so the
    // bounds were checked against this exact value and both derivatives below describe it.
    const normalized = dto.text;
    const inputChars = [...normalized].length; // code points — stable across surrogate pairs
    const inputSha256 = sha256Hex(normalized);
    const fingerprint: AiInputFingerprint = {inputSha256, inputChars};

    // rule 5 — BREAKER BEFORE BUDGET. An open breaker must not reserve tokens.
    if (await this.llm.isBreakerOpen()) {
      this.logger.warn('AI parse rejected: circuit breaker open', {
        inputSha256,
        inputChars,
        correlationId: caller.correlationId,
      });
      throw AiUnavailableError;
    }

    // rule 9 — a CACHE HIT spends nothing and still produces the caller's own row + audit entry.
    const cacheStartedAt = Date.now();
    const cached = await this.spend.readCachedOutput(inputSha256);
    if (cached) {
      // rule 13 must hold for the PERSISTED ROW, not only for this response. The cached slug is
      // re-resolved through the allow-list and the output is then rebuilt from THAT result exactly
      // as `settle()` does — never spread from the cache entry. Within the 24h TTL the specialty can
      // be renamed or deleted (or the lookup can fail and degrade to null); spreading would keep the
      // cached slug and `slugRejected: false` on the row, so `GET /ai/inferences` would hand back a
      // slug the allow-list had just rejected and contradict the POST for the same id.
      const proposed = cached.output.suggestedSpecialtySlug;
      const specialty = await this.resolveSpecialty(proposed);
      const output: ComplaintParseOutput = {
        ...cached.output,
        suggestedSpecialtySlug: specialty?.slug ?? null,
        slugRejected: proposed !== null && specialty === null,
        cached: true,
      };
      const spend: AiParseOutcomeSpend = {
        model: cached.model,
        promptVersion: cached.promptVersion,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        latencyMs: Date.now() - cacheStartedAt,
      };
      const cachedResult = await this.persistSuccess(caller, fingerprint, {output, specialty}, spend);
      this.logParseOutcome(caller, fingerprint, output, spend);
      return cachedResult;
    }

    // The catalog read happens BEFORE the reservation because the injected catalog is billed input
    // too and therefore belongs in the worst case.
    const instructions = buildInstructions(await this.catalogLines(caller.correlationId));
    const input = buildComplaintInput(normalized);

    // Worst case = every character we send, at the cheapest plausible tokens-per-char FOR ITS SCRIPT,
    // PLUS the full output allowance. The instructions are counted deliberately: the system prompt
    // and the injected catalog are billed input, so omitting them makes the "worst case"
    // systematically short and turns a hard ceiling into a soft one (ai spec §7.3).
    const worstCase =
      this.tokenCeiling(normalized, inputChars) +
      this.tokenCeiling(instructions, instructions.length) +
      env.openai.maxOutputTokens;

    // rules 6/7 — reserve before the call, fail closed on Redis, release on a budget breach.
    const reservation = await this.spend.reserve(caller.userId, worstCase);

    // rule 8 — EVERY reserve is reconciled EXACTLY ONCE, including on refusal, truncation, provider
    // error and thrown exceptions. `usage` stays null until the provider reports something, so a
    // pre-provider throw refunds the whole reservation.
    let usage: LlmUsage | null = null;
    try {
      const startedAt = Date.now();
      let outcome: LlmCallOutcome;
      try {
        outcome = await this.llm.createJson({
          instructions,
          input,
          schemaName: COMPLAINT_PARSE_SCHEMA_NAME,
          schema: COMPLAINT_PARSE_SCHEMA,
          maxOutputTokens: env.openai.maxOutputTokens,
          // sha256(userId) — an abuse signal for the provider, never the raw id.
          userHash: sha256Hex(String(caller.userId)),
          ...(caller.correlationId ? {correlationId: caller.correlationId} : {}),
        });
        usage = outcome.usage;
      } catch (err) {
        // A provider error still LEAVES A ROW (rule 16) with whatever the provider says it consumed.
        // `err.usage` is the only reason an LlmError carries data at all.
        usage = isLlmError(err) && err.usage ? err.usage : null;
        const appError = isLlmError(err) && err.code === 'LlmOutputInvalid'
          ? AiOutputInvalidError
          : AiUnavailableError;
        await this.persistFailure(
          caller,
          fingerprint,
          appError.code,
          usage,
          Date.now() - startedAt,
        );
        throw appError;
      }

      // rule 11 — a REFUSAL is an outcome, not an error to hide. The provider's refusal text was
      // already discarded inside lib/llm-client; nothing about it is stored or returned.
      if (outcome.kind === 'refused') {
        this.logger.warn('AI parse refused by provider', {
          inputSha256,
          inputChars,
          refusalReason: outcome.reason,
          model: outcome.model,
          responseId: outcome.responseId,
          correlationId: caller.correlationId,
        });
        await this.persistFailure(
          caller,
          fingerprint,
          AiRefusedError.code,
          usage,
          outcome.latencyMs,
          AiInferenceStatus.Refused,
          outcome.model,
        );
        throw AiRefusedError;
      }

      // rule 10 — `incomplete` is a HARD failure. The text is never parsed, never stored, never
      // returned: a truncated body is either unparseable or (worse) parseable-but-truncated.
      if (outcome.kind === 'incomplete') {
        this.logger.warn('AI response incomplete (never parsed)', {
          inputSha256,
          inputChars,
          incompleteReason: outcome.reason,
          model: outcome.model,
          responseId: outcome.responseId,
          correlationId: caller.correlationId,
        });
        await this.persistFailure(
          caller,
          fingerprint,
          AiResponseIncompleteError.code,
          usage,
          outcome.latencyMs,
          AiInferenceStatus.Failed,
          outcome.model,
        );
        throw AiResponseIncompleteError;
      }

      // rule 12 — MODEL OUTPUT IS UNTRUSTED INPUT.
      let validated: ComplaintParseOutputDto;
      try {
        validated = await parseComplaintOutput(outcome.text);
      } catch (err) {
        await this.persistFailure(
          caller,
          fingerprint,
          AiOutputInvalidError.code,
          usage,
          outcome.latencyMs,
          AiInferenceStatus.Failed,
          outcome.model,
        );
        throw err;
      }

      // Hygiene → allow-list → coherence → escalate-only backstop.
      const resolved = await this.settle(validated, normalized);

      const spent: AiParseOutcomeSpend = {
        model: outcome.model,
        promptVersion: COMPLAINT_PARSE_PROMPT_VERSION,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        totalTokens: usage.totalTokens,
        latencyMs: outcome.latencyMs,
        responseId: outcome.responseId,
      };
      const result = await this.persistSuccess(caller, fingerprint, resolved, spent);

      // Cache AFTER the commit, so a cached entry always corresponds to a persisted, audited row.
      // Only successes are cached — a transient failure must never be sticky.
      await this.spend.writeCachedOutput(inputSha256, resolved.output, outcome.model);

      this.logParseOutcome(caller, fingerprint, resolved.output, spent);

      return result;
    } finally {
      // Reconcile on `usage.total_tokens` — the figure the provider actually charges. With prompt
      // caching `inputTokens + outputTokens` diverges from it, so the sum would misreport spend.
      await this.spend.reconcile(reservation, usage?.totalTokens ?? 0);
    }
  }

  // ══════════════════════════════════════════════════════════════════════════════════════════
  // GET /ai/inferences — the caller's OWN history
  // ══════════════════════════════════════════════════════════════════════════════════════════
  //
  // rule 18 — a SCOPED query, never a fetch-then-compare. There is no by-id read path in this
  // module, so nothing exists whose existence could leak; a cursor pointing at another user's row
  // just yields an empty page. Not gated by the kill switch: history is the caller's own spend
  // record and stays readable when the feature is off.
  async listOwn(caller: AiCaller, query: AiInferenceListQuery): Promise<Page<AiInference>> {
    // Clamped again here (the DTO also bounds it) so a non-HTTP caller cannot widen the page.
    const limit = Math.min(Math.max(1, query.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
    return aiRepo.listAiInferencesByUser(caller.userId, {
      limit,
      ...(query.cursor ? {cursor: query.cursor} : {}),
    });
  }

  // The worst-case token count for one segment of what we send, at the cheapest plausible
  // tokens-per-character FOR THAT SEGMENT'S SCRIPT (see the constants above).
  private tokenCeiling(text: string, chars: number): number {
    return Math.ceil(
      chars / (isMajorityNonAscii(text) ? CHARS_PER_TOKEN_NON_LATIN : CHARS_PER_TOKEN_LATIN),
    );
  }

  // ONE outcome log line for BOTH success paths — a fresh parse and a cache hit. Hoisted here
  // precisely so `cached` reports what actually happened (ai spec §10.3): a hard-coded `false` makes
  // the cache-hit rate unobservable, and a hit that returns before the log makes it invisible.
  // Counters, ids and the fingerprint only — never complaint text, never symptom labels.
  private logParseOutcome(
    caller: AiCaller,
    fingerprint: AiInputFingerprint,
    output: ComplaintParseOutput,
    spent: AiParseOutcomeSpend,
  ): void {
    this.logger.info('AI complaint parsed', {
      inputSha256: fingerprint.inputSha256,
      inputChars: fingerprint.inputChars,
      status: AiInferenceStatus.Succeeded,
      model: spent.model,
      promptVersion: spent.promptVersion,
      inputTokens: spent.inputTokens,
      outputTokens: spent.outputTokens,
      totalTokens: spent.totalTokens,
      latencyMs: spent.latencyMs,
      // Absent on a cache hit: there was no provider call to identify.
      ...(spent.responseId !== undefined ? {responseId: spent.responseId} : {}),
      cached: output.cached,
      redFlag: output.redFlag,
      slugRejected: output.slugRejected,
      backstopMatched: output.backstopMatched,
      estimatedCostUsd: estimateCostUsd(
        spent.inputTokens,
        spent.outputTokens,
        env.openai.pricePer1mInput,
        env.openai.pricePer1mOutput,
      ),
      correlationId: caller.correlationId,
    });
  }

  // ── Validation chain, part 2: hygiene → allow-list → coherence → backstop ───────────────────

  private async settle(
    validated: ComplaintParseOutputDto,
    normalizedInput: string,
  ): Promise<ResolvedComplaintParse> {
    // Step 5 — SYMPTOM HYGIENE. Labels are DATA: trimmed, control-stripped, de-duplicated
    // case-insensitively (source order kept) and capped. No client is invited to render them as
    // markup, and nothing here re-interprets them.
    const symptoms = this.cleanSymptoms(validated.symptoms);

    // Step 6 — SPECIALTY ALLOW-LIST via the specialties SERVICE (never its repository — CLAUDE.md
    // §3). An unknown slug becomes null with `slugRejected: true`. NO fuzzy matching, no
    // normalize-and-retry, no invention: a fuzzy match is an injection AMPLIFIER, turning a
    // near-miss the model was told not to produce into a confident routing decision.
    const proposed = validated.suggestedSpecialtySlug;
    const specialty = proposed === null ? null : await this.resolveSpecialty(proposed);
    const slugRejected = proposed !== null && specialty === null;

    // Step 7a — COHERENCE, both ways (rule 14).
    let redFlag = validated.redFlag;
    let urgency = validated.urgency;
    if (redFlag) urgency = AiUrgency.Emergency;
    if (urgency === AiUrgency.Emergency) redFlag = true;

    // Step 7b — the deterministic, ESCALATE-ONLY backstop. It may only set the coherent emergency
    // pair; it never lowers `redFlag`, never softens `urgency`, and never rewrites symptoms,
    // duration or specialty — so rule 14's invariant still holds afterwards. It also never fires on
    // a validation failure: an invalid output stayed a 502 above and never reaches this line.
    const backstopMatched = matchesRedFlagBackstop(normalizedInput);
    if (backstopMatched) {
      redFlag = true;
      urgency = AiUrgency.Emergency;
    }

    return {
      output: {
        symptoms,
        durationDays: validated.durationDays,
        suggestedSpecialtySlug: specialty?.slug ?? null,
        urgency,
        redFlag,
        slugRejected,
        backstopMatched,
        cached: false,
      },
      specialty,
    };
  }

  private cleanSymptoms(labels: string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of labels) {
      const label = raw.replace(LABEL_CONTROL_CHARS, '').trim();
      if (label.length === 0) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(label);
      if (out.length === MAX_SYMPTOMS) break;
    }
    return out;
  }

  // A specialties-lookup FAILURE is treated as "not resolvable" ⇒ null. Degrade, never return an
  // unchecked slug (ai spec §13.1: specialties down ⇒ 200 with suggestedSpecialty: null).
  private async resolveSpecialty(slug: string | null): Promise<Specialty | null> {
    if (slug === null) return null;
    try {
      return await this.specialties.resolveBySlug(slug);
    } catch (err) {
      this.logger.warn('Specialty allow-list lookup failed; treating slug as unresolvable', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  // ── The prompt catalog (degrade, never fail) ────────────────────────────────────────────────
  //
  // Read through the specialties SERVICE, cached in Redis. A failure of the catalog READ degrades to
  // an EMPTY section — the model then returns null or a slug the allow-list drops. It must never fail
  // the request: the allow-list, not the prompt, is authoritative for slugs.
  private async catalogLines(correlationId?: string): Promise<string[]> {
    const cachedLines = await this.spend.readCatalogLines();
    if (cachedLines) return cachedLines;

    try {
      const lines: string[] = [];
      let cursor: string | undefined;
      // `list` is cursor-paginated with a max page of 100, so the 200-entry cap needs at most two
      // round trips. Ordered by name for a stable, diff-able prompt.
      while (lines.length < MAX_CATALOG_SLUGS) {
        const page = await this.specialties.list({
          limit: Math.min(100, MAX_CATALOG_SLUGS - lines.length),
          sortBy: 'name',
          sortOrder: 'asc',
          ...(cursor ? {cursor} : {}),
        });
        for (const specialty of page.data) {
          lines.push(catalogLine(specialty.slug, specialty.name));
        }
        if (!page.meta.hasMore || !page.meta.nextCursor) break;
        cursor = page.meta.nextCursor;
      }
      await this.spend.writeCatalogLines(lines);
      return lines;
    } catch (err) {
      this.logger.warn('AI prompt catalog read failed; emitting an empty catalog section', {
        correlationId,
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  // ── Persistence + audit (ONE transaction) ───────────────────────────────────────────────────

  private async persistSuccess(
    caller: AiCaller,
    fingerprint: AiInputFingerprint,
    resolved: ResolvedComplaintParse,
    spend: AiParseOutcomeSpend,
  ): Promise<ComplaintParseResult> {
    const inference = await this.persist(caller, {
      kind: AiInferenceKind.ComplaintParse,
      requestedByUserId: caller.userId,
      inputSha256: fingerprint.inputSha256,
      inputChars: fingerprint.inputChars,
      status: AiInferenceStatus.Succeeded,
      output: resolved.output,
      errorCode: null,
      redFlag: resolved.output.redFlag,
      model: spend.model,
      promptVersion: spend.promptVersion,
      inputTokens: spend.inputTokens,
      outputTokens: spend.outputTokens,
      latencyMs: spend.latencyMs,
    });
    return {inference, specialty: resolved.specialty};
  }

  private async persistFailure(
    caller: AiCaller,
    fingerprint: AiInputFingerprint,
    errorCode: string,
    usage: LlmUsage | null,
    latencyMs: number,
    status: AiInferenceStatus = AiInferenceStatus.Failed,
    model: string = env.openai.model,
  ): Promise<void> {
    await this.persist(caller, {
      kind: AiInferenceKind.ComplaintParse,
      requestedByUserId: caller.userId,
      inputSha256: fingerprint.inputSha256,
      inputChars: fingerprint.inputChars,
      status,
      output: null,
      errorCode,
      // `red_flag` has no DB default because it is a safety column — false is stated explicitly on
      // every failure path rather than implied.
      redFlag: false,
      model,
      promptVersion: COMPLAINT_PARSE_PROMPT_VERSION,
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      latencyMs: Math.max(0, latencyMs),
    });
  }

  // rule 17 — THE ROW AND ITS AUDIT ENTRY ARE ONE TRANSACTION. If the audit write fails, nothing
  // commits and the parse result is NOT returned (500 AuditWriteFailed): no unaudited AI output ever
  // reaches a user. The reconcile in the caller's `finally` still runs.
  private async persist(caller: AiCaller, data: NewAiInference): Promise<AiInference> {
    const trx = await db.transaction();
    try {
      const inference = await aiRepo.insertAiInference(data, trx);
      await this.audit.record(
        {
          actorUserId: caller.userId,
          action: AuditAction.AiComplaintParse,
          entityType: AuditEntityType.AiInference,
          entityId: inference.id,
          metadata: this.auditMetadata(data),
        },
        trx,
      );
      // rule 15 — escalation is flag + audit, in ONE place.
      if (data.redFlag) {
        await this.escalateRedFlag(caller, inference, data, trx);
      }
      await trx.commit();
      return inference;
    } catch (err) {
      await trx.rollback();
      throw err;
    }
  }

  // THE ESCALATION SEAM (ai spec §12.4). Today escalation is exactly three things: the flag +
  // emergency advisory in the response, this audit entry, and a warn log for an ops alert. There is
  // NO notification service in this platform yet, so nothing pages a human automatically — a KNOWN,
  // deliberately bounded limitation.
  //
  // When a notification/paging service lands, the real page goes HERE and nowhere else; no other code
  // path changes. That is the entire reason this is a single private method rather than two inline
  // statements.
  private async escalateRedFlag(
    caller: AiCaller,
    inference: AiInference,
    data: NewAiInference,
    trx: Knex,
  ): Promise<void> {
    const symptomCount = data.output?.symptoms.length ?? 0;
    await this.audit.record(
      {
        actorUserId: caller.userId,
        action: AuditAction.AiRedFlagEscalated,
        entityType: AuditEntityType.AiInference,
        entityId: inference.id,
        metadata: {
          urgency: AiUrgency.Emergency,
          symptomCount,
          backstopMatched: data.output?.backstopMatched ?? false,
        },
      },
      trx,
    );
    // Stable message so an ops alert can key on it. Ids/counters ONLY — no symptom strings, no
    // complaint, no model output (CLAUDE.md §8).
    this.logger.warn('AI red flag raised', {
      inferenceId: inference.publicId,
      inputSha256: data.inputSha256,
      inputChars: data.inputChars,
      symptomCount,
      backstopMatched: data.output?.backstopMatched ?? false,
      model: data.model,
      promptVersion: data.promptVersion,
      correlationId: caller.correlationId,
    });
  }

  // Audit metadata is SCALARS ONLY (AuditMetadata). No text, ever: no symptom labels, no complaint,
  // no model output. `inputSha256` is permitted — it is the same non-reversible fingerprint already
  // stored on the row. Symptom COUNTS are fine; symptom STRINGS are not.
  private auditMetadata(data: NewAiInference): AuditMetadata {
    const metadata: AuditMetadata = {
      status: data.status,
      redFlag: data.redFlag,
      inputChars: data.inputChars,
      inputSha256: data.inputSha256,
      inputTokens: data.inputTokens,
      outputTokens: data.outputTokens,
      latencyMs: data.latencyMs,
      model: data.model,
      promptVersion: data.promptVersion,
      cached: data.output?.cached ?? false,
      slugRejected: data.output?.slugRejected ?? false,
      backstopMatched: data.output?.backstopMatched ?? false,
      symptomCount: data.output?.symptoms.length ?? 0,
    };
    if (data.output) metadata.urgency = data.output.urgency;
    if (data.errorCode !== null) metadata.errorCode = data.errorCode;
    return metadata;
  }
}

// Lower-case hex SHA-256. Used for the row fingerprint / content-cache key (of the NORMALIZED
// complaint) and for the provider's `user` field (of the numeric user id) — never to store anything
// reversible.
function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
