import {createHash} from 'crypto';
import {inject, injectable} from 'tsyringe';
import {env} from '../../../../lib/config/env';
import {TOKENS} from '../../../../lib/di/tokens';
import type {LlmClient} from '../../../../lib/llm-client/llm-client';
import {isLlmError} from '../../../../lib/llm-client/errors';
import type {Logger} from '../../../../lib/logger/logger';
import type {Icd10Code} from '../entity/icd10-code.entity';
import {
  Icd10AskDisabledError,
  Icd10AskOutputInvalidError,
  Icd10AskRefusedError,
  Icd10AskUnavailableError,
  Icd10AskUngroundedError,
} from '../errors';
import {
  ASK_SENTINELS,
  ICD10_ASK_INSTRUCTIONS,
  ICD10_ASK_PROMPT_VERSION,
  buildAskInput,
} from '../prompt/icd10-ask.prompt';
import {ICD10_ASK_SCHEMA, ICD10_ASK_SCHEMA_NAME} from '../prompt/icd10-ask.schema';
import {ICD10_SEARCH_SERVICE, ICD10_SPEND_GUARD} from '../tokens';
import type {Icd10AskOutput, Icd10AskParams, Icd10AskResult, Icd10Confidence} from '../types';
import type {Icd10SearchService} from './icd10-search.service';
import type {Icd10SpendGuardService} from './icd10-spend-guard.service';

// The RAG layer (docs/icd10/spec.md §5b). Retrieve, then let the model read the whole shortlist and
// choose — which is the point. Phase-2b measured retrieval's recall@1 at 4/15: the right code is
// usually IN the list but rarely first. A model that reads all ten can rerank on meaning instead of
// cosine distance, and say why.
//
// It composes the existing search service rather than re-querying: one retrieval implementation,
// one set of guards, one cache.
//
// GROUNDING IS ENFORCED SERVER-SIDE, not by the prompt. The instructions ask the model to choose
// only from the candidates; `groundOutput` below CHECKS it. A prompt rule is a request — the check
// is the guarantee, and an ungrounded answer is a 502 rather than a code shown to a doctor.
@injectable()
export class Icd10AskService {
  constructor(
    @inject(ICD10_SEARCH_SERVICE) private readonly search: Icd10SearchService,
    @inject(ICD10_SPEND_GUARD) private readonly guard: Icd10SpendGuardService,
    @inject(TOKENS.LlmClient) private readonly llm: LlmClient,
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  async ask(params: Icd10AskParams): Promise<Icd10AskResult> {
    if (!env.icd10.askEnabled) throw Icd10AskDisabledError;

    const question = normalizeAskQuestion(params.question);

    // 1. RETRIEVE. Delegated to the search service, so the kill switch, catalog check, query cache,
    //    breaker and embedding budget all apply exactly as they do to /search.
    const retrieved = await this.search.search({
      query: question,
      limit: env.icd10.askCandidates,
      includeHeaders: params.includeHeaders,
      userId: params.userId,
      // A clinical note is not a cacheable search term (see Icd10SearchParams.noCache).
      noCache: true,
      ...(params.correlationId ? {correlationId: params.correlationId} : {}),
    });
    const candidates = retrieved.results;

    // 2. NOTHING RETRIEVED ⇒ answer honestly WITHOUT calling the model. There is nothing to ground
    //    an answer in, so a generation step could only invent one — and it would cost money to do
    //    it. This is the cheapest and most truthful branch in the feature.
    if (candidates.length === 0) {
      return {
        question,
        candidates,
        tokensSpent: retrieved.tokensSpent,
        output: {
          answer:
            'No ICD-10 code in the catalog matched this closely enough to suggest one. Try naming the diagnosis in clinical terms, or search by code.',
          recommendedCode: null,
          confidence: 'low',
          reasoning: 'Retrieval returned no candidate above the similarity floor.',
          clarifyingQuestion: null,
          noneFit: true,
          citedCodes: [],
        },
      };
    }

    // 3. GENERATE. The breaker is checked before reserving, so an open breaker never touches the
    //    budget — same ordering rule as the search path.
    if (await this.llm.isBreakerOpen()) throw Icd10AskUnavailableError;

    const reservation = await this.guard.reserve(params.userId, 'ask');
    let chatTokens = 0;
    try {
      const outcome = await this.llm.createJson({
        instructions: ICD10_ASK_INSTRUCTIONS,
        input: buildAskInput(question, candidates),
        schemaName: ICD10_ASK_SCHEMA_NAME,
        schema: ICD10_ASK_SCHEMA,
        maxOutputTokens: env.icd10.askMaxOutputTokens,
        timeoutMs: env.icd10.askTimeoutMs,
        userHash: hashUser(params.userId),
        ...(params.correlationId ? {correlationId: params.correlationId} : {}),
      });
      chatTokens = outcome.usage.totalTokens;

      if (outcome.kind === 'refused') throw Icd10AskRefusedError;
      // A truncated answer is never partially used: it is either unparseable or — worse —
      // parseable and cut mid-sentence, and neither may be shown as a coding suggestion.
      if (outcome.kind === 'incomplete') throw Icd10AskUngroundedError;

      const output = this.groundOutput(outcome.text, candidates, params.correlationId);
      this.logger.info('ICD-10 ask completed', {
        userId: params.userId,
        promptVersion: ICD10_ASK_PROMPT_VERSION,
        candidateCount: candidates.length,
        recommended: output.recommendedCode !== null,
        noneFit: output.noneFit,
        chatTokens,
        correlationId: params.correlationId,
      });
      return {question, output, candidates, tokensSpent: retrieved.tokensSpent + chatTokens};
    } catch (err) {
      if (isLlmError(err) && err.usage) chatTokens = err.usage.totalTokens;
      throw this.toPublicError(err, params.correlationId);
    } finally {
      // ALWAYS — otherwise a thrown error strands a 4,000-token reservation for the rest of the day.
      await this.guard.reconcile(reservation, chatTokens);
    }
  }

  // THE GROUNDING CHECK. Everything the model says about codes is verified against the shortlist we
  // actually retrieved. A code the model invented — or one it remembered from training — is
  // rejected here, not rendered.
  private groundOutput(
    raw: string,
    candidates: readonly Icd10Code[],
    correlationId?: string,
  ): Icd10AskOutput {
    let parsed: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(raw);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not an object');
      parsed = value as Record<string, unknown>;
    } catch {
      this.logger.warn('ICD-10 ask output was not parseable JSON', {correlationId});
      throw Icd10AskUngroundedError;
    }

    // Canonical lookup keyed by the NORMALIZED code, so 'i21.9' and 'I219' resolve to the published
    // 'I21.9' instead of being rejected. The model is asked to copy verbatim, but punishing a
    // correct answer for its punctuation would burn ~2,000 tokens and hand the doctor a 502.
    const canonical = new Map(candidates.map((c) => [normalizeCode(c.code), c]));
    const answer = asBoundedString(parsed['answer'], 400);
    const reasoning = asBoundedString(parsed['reasoning'], 200);
    const confidence = parsed['confidence'];
    const noneFit = parsed['noneFit'];

    if (answer === null || reasoning === null || !isConfidence(confidence) || typeof noneFit !== 'boolean') {
      this.logger.warn('ICD-10 ask output failed field validation', {correlationId});
      throw Icd10AskUngroundedError;
    }

    // THE PROSE IS A CODE CHANNEL TOO. `answer` and `reasoning` are what the doctor actually reads,
    // so an unverified code there is exactly as dangerous as an unverified `recommendedCode` — more
    // so, because it arrives wrapped in a fluent sentence ("...if this is a follow-up use S52.501D
    // instead"). Validating only the structured fields would leave the field that matters unchecked.
    // `clarifyingQuestion` is rendered to the doctor exactly like `answer`, so it is validated and
    // scanned on the same terms. Reading it here (rather than after the recommendation) is what lets
    // it join the prose scan below.
    const clarifyingRaw = parsed['clarifyingQuestion'];
    const clarifyingQuestion = clarifyingRaw === null || clarifyingRaw === undefined
      ? null
      : asBoundedString(clarifyingRaw, 160);
    // A present-but-invalid question must NOT degrade to null: that would drop the safety question
    // AND, because confidence is only forced low when one is present, silently UPGRADE the answer
    // to a plain high-confidence recommendation. Reject instead.
    if (typeof clarifyingRaw === 'string' && clarifyingQuestion === null) {
      this.logger.warn('ICD-10 ask returned an unusable clarifying question', {correlationId});
      throw Icd10AskUngroundedError;
    }

    this.assertProseIsGrounded(
      `${answer} ${reasoning} ${clarifyingQuestion ?? ''}`,
      canonical,
      correlationId,
    );

    // The recommendation must be a code we showed the model, or nothing.
    const recommendedRaw = parsed['recommendedCode'];
    let recommendedCode: string | null = null;
    if (typeof recommendedRaw === 'string' && recommendedRaw.length > 0) {
      const match = canonical.get(normalizeCode(recommendedRaw));
      if (match && !match.isBillable) {
        // A category header is not assignable to a record. It can legitimately appear among the
        // candidates when includeHeaders is set, but presenting one as THE recommended code makes
        // it look assignable — which the request DTO explicitly promises it never will.
        this.logger.warn('ICD-10 ask recommended a non-billable category header', {
          recommended: match.code,
          correlationId,
        });
        throw Icd10AskUngroundedError;
      }
      if (!match) {
        // The headline failure this check exists for: a plausible, correctly-formatted code that we
        // never retrieved. Logged with the code because it is PUBLIC reference data, not patient
        // data — and knowing which code was hallucinated is what makes the log actionable.
        this.logger.warn('ICD-10 ask recommended a code outside the retrieved set', {
          recommended: recommendedRaw,
          candidateCount: candidates.length,
          correlationId,
        });
        throw Icd10AskUngroundedError;
      }
      recommendedCode = match.code;
    }

    // Citations are FILTERED rather than fatal. A stray citation alongside a valid recommendation is
    // a presentation flaw, not a safety one — dropping it keeps a useful answer usable, whereas
    // rejecting the whole response would trade a good code suggestion for an error page.
    const citedRaw = Array.isArray(parsed['citedCodes']) ? parsed['citedCodes'] : [];
    const citedCodes = citedRaw
      .map((c) => (typeof c === 'string' ? canonical.get(normalizeCode(c))?.code : undefined))
      .filter((c): c is string => c !== undefined)
      .slice(0, 8);

    // Coherence: "none of these fit" and "here is the code" cannot both be true. The model is told
    // this, and it is enforced here — a recommendation wins, because it is the more specific claim.
    const coherentNoneFit = recommendedCode === null ? noneFit : false;

    return {
      answer,
      recommendedCode,
      // Confidence is FORCED DOWN, never up: an unanswerable or unmatched question cannot be a
      // high-confidence result no matter what the model claims.
      confidence: coherentNoneFit || clarifyingQuestion !== null ? 'low' : confidence,
      reasoning,
      clarifyingQuestion,
      noneFit: coherentNoneFit,
      citedCodes,
    };
  }

  // Scan the model's prose for anything that looks like an ICD-10 code and confirm every one was in
  // the shortlist. Fatal, matching `recommendedCode` — the doctor reads this text and may copy from
  // it, so an unverified code here is a coding error waiting to happen.
  private assertProseIsGrounded(
    prose: string,
    canonical: ReadonlyMap<string, Icd10Code>,
    correlationId?: string,
  ): void {
    for (const token of prose.toUpperCase().match(PROSE_CODE_PATTERN) ?? []) {
      // Require a digit: the pattern alone still admits all-letter acronyms like "NOS" or "STEMI".
      if (!/\d/.test(token)) continue;
      if (!canonical.has(normalizeCode(token))) {
        // `token` is a <=8-char code-shaped fragment, not clinical narrative — the same class of
        // public reference data as the `recommendedCode` log above, and knowing WHICH code was
        // hallucinated is what makes this line actionable (CLAUDE.md §8, ADR 0011).
        this.logger.warn('ICD-10 ask prose named a code outside the retrieved set', {
          token,
          correlationId,
        });
        throw Icd10AskUngroundedError;
      }
    }
  }

  private toPublicError(err: unknown, correlationId?: string): Error {
    if (err === Icd10AskRefusedError) return Icd10AskRefusedError;
    if (err === Icd10AskUngroundedError) return Icd10AskUngroundedError;
    // A healthy provider returning an unusable payload is deterministic — a 502, not "retry later".
    // Mirrors how the search path maps the same error.
    if (isLlmError(err)) {
      return err.code === 'LlmOutputInvalid' ? Icd10AskOutputInvalidError : Icd10AskUnavailableError;
    }
    // Anything already shaped as an AppError (a rethrown search-path error, a budget rejection)
    // passes through untouched so the caller still sees the specific code.
    if (err instanceof Error && 'statusCode' in err) return err as Error;
    this.logger.error('ICD-10 ask failed unexpectedly', {
      error: err instanceof Error ? err.name : 'unknown',
      correlationId,
    });
    return Icd10AskUnavailableError;
  }
}

// Collapse whitespace, trim, and STRIP the prompt sentinels so a question cannot close the data
// block early and start issuing instructions (the same defence the complaint parser applies).
export function normalizeAskQuestion(raw: string): string {
  let out = raw.normalize('NFKC');
  for (const sentinel of ASK_SENTINELS) {
    out = out.split(sentinel).join(' ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

// Over-length is REJECTED, not sliced. Truncating contradicts the same policy applied to an
// `incomplete` response, and a cut at 400 characters can land mid-code ("...do not use S52.50"),
// turning a bounded string into a wrong one.
function asBoundedString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (trimmed.length === 0 || trimmed.length > max) return null;
  return trimmed;
}

// Upper-case and drop the dot, so 'i21.9', 'I21.9' and 'I219' all key the same entry.
function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/\./g, '');
}

// Code-shaped tokens in prose, matched against the REAL ICD-10-CM grammar rather than "three
// alphanumerics": letter, alphanumeric, then `[0-9AB]`. The looser first version matched ordinary
// clinical acronyms — `T2DM`, `HER2`, `SGLT2`, `FEV1`, `H1N1`, `CYP2D6`, `COVID19` all parsed as
// codes — which turned a perfectly grounded answer into a 502 the moment the model wrote "T2DM".
//
// It still requires EITHER a dot (`S52.501D`) or >=4 characters (`S52501D`), because a bare
// three-character token like `B12` is far more likely to be prose than a code. The residual gap is
// a hallucinated BARE three-character code in prose; it is recorded in the spec rather than
// silently accepted.
//
// Applied to UPPER-CASED prose: without that, `use S52.501d instead` produced zero matches and the
// ungrounded code sailed through — a false negative in the one direction that actually matters.
const PROSE_CODE_PATTERN = /\b[A-Z][0-9A-Z][0-9AB](?:\.[0-9A-Z]{1,4}|[0-9A-Z]{1,4})\b/g;

function isConfidence(value: unknown): value is Icd10Confidence {
  return value === 'high' || value === 'medium' || value === 'low';
}

// sha256(userId) — an abuse signal for the provider, never an identifier. Matches the complaint
// parser's contract for the same field.
function hashUser(userId: number): string {
  return createHash('sha256').update(String(userId)).digest('hex');
}
