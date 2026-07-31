import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {env} from '../../../../lib/config/env';
import {sendSuccess} from '../../../../lib/http/response';
import {validateBody} from '../../../../lib/validation/validate';
import {secondsUntilUtcMidnight} from '../../../../pkg/utils/time';
import {Icd10AskRequestDto} from '../dto/icd10-ask-request.dto';
import {Icd10AskDto} from '../dto/icd10-ask-response.dto';
import {Icd10SearchQueryDto} from '../dto/icd10-search-query.dto';
import {Icd10SearchDto} from '../dto/icd10-search-response.dto';
import {
  Icd10AskDailyTokenBudgetExceededError,
  Icd10DailyTokenBudgetExceededError,
} from '../errors';
import {ICD10_ASK_SERVICE, ICD10_SEARCH_SERVICE} from '../tokens';
import type {Icd10AskService} from '../service/icd10-ask.service';
import type {Icd10SearchService} from '../service/icd10-search.service';

// ICD-10 controller (docs/icd10/spec.md §3). validate → service → DTO → sendSuccess, `catch → next`.
//
// Authentication and the doctor/admin role guard are enforced by the route middleware; the acting
// user comes from the VERIFIED JWT here and nowhere else — never from a query param or an
// `X-User-Id` header (CLAUDE.md §14–15).
@injectable()
export class Icd10Controller {
  constructor(
    @inject(ICD10_SEARCH_SERVICE) private readonly search: Icd10SearchService,
    @inject(ICD10_ASK_SERVICE) private readonly assistant: Icd10AskService,
  ) {}

  // GET /api/ai/icd10/search → 200 with a ranked, ADVISORY list.
  //
  // A GET (not a POST) because it is a read with no state change and no spend record: it is
  // cacheable, safe to retry, and idempotent by construction. The query does travel in the URL,
  // which is why it is never logged, never persisted, and why access is restricted to doctors and
  // admins over TLS (docs/icd10/spec.md §10.3).
  searchCodes = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = await validateBody(Icd10SearchQueryDto, req.query);
      const result = await this.search.search({
        query: query.q,
        limit: query.limit ?? env.icd10.maxLimit,
        includeHeaders: query.includeHeaders ?? false,
        userId: req.user?.userId ?? 0,
        ...(req.correlationId ? {correlationId: req.correlationId} : {}),
      });
      sendSuccess(res, Icd10SearchDto.from(result.query, result.mode, result.results));
    } catch (err) {
      // A daily-quota rejection carries Retry-After to the next UTC midnight, where budgets reset,
      // so a client backs off usefully instead of retrying into the same wall. Set here because
      // the guard that raises it lives in the service, not in middleware.
      if (err === Icd10DailyTokenBudgetExceededError && !res.headersSent) {
        res.setHeader('Retry-After', String(secondsUntilUtcMidnight()));
      }
      next(err);
    }
  };

  // POST /api/ai/icd10/ask → 200 with a grounded, ADVISORY answer.
  //
  // A POST (not a GET) because it spends chat tokens on every call and carries a clinical note in
  // the body rather than the URL — a note has no business in an access log or a browser history.
  // It is NOT idempotency-keyed: nothing is written, so there is no state to replay.
  ask = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(Icd10AskRequestDto, req.body);
      const result = await this.assistant.ask({
        question: dto.question,
        includeHeaders: dto.includeHeaders ?? false,
        userId: req.user?.userId ?? 0,
        ...(req.correlationId ? {correlationId: req.correlationId} : {}),
      });
      sendSuccess(res, Icd10AskDto.from(result.question, result.output, result.candidates));
    } catch (err) {
      // The ask surface raises its OWN quota error, so both must be handled — otherwise an
      // assistant 429 ships without the Retry-After a client needs to back off usefully.
      if (
        (err === Icd10AskDailyTokenBudgetExceededError || err === Icd10DailyTokenBudgetExceededError) &&
        !res.headersSent
      ) {
        res.setHeader('Retry-After', String(secondsUntilUtcMidnight()));
      }
      next(err);
    }
  };
}
