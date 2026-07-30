import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {sendPaginated, sendSuccess} from '../../../lib/http/response';
import {validateBody} from '../../../lib/validation/validate';
import {secondsUntilUtcMidnight} from '../../../pkg/utils/time';
import {AiInferenceQueryDto} from '../dto/ai-inference-query.dto';
import {AiInferenceDto} from '../dto/ai-inference-response.dto';
import {ComplaintParseRequestDto} from '../dto/complaint-parse-request.dto';
import {ComplaintParseDto} from '../dto/complaint-parse-response.dto';
import {AiDailyTokenBudgetExceededError} from '../errors';
import {AI_SERVICE} from '../tokens';
import type {AiCaller} from '../types';
import type {AiService} from '../service/ai.service';

// AI controller (ai spec §3). validate → service → DTO → send*, `catch → next`.
//
// Authentication and the `patient`-only role guard are enforced by the route middleware; the acting
// user is taken from the VERIFIED JWT here and nowhere else — never from the body, a query param, or
// an `X-User-Id` header (CLAUDE.md §14–15).
@injectable()
export class AiController {
  constructor(@inject(AI_SERVICE) private readonly ai: AiService) {}

  // POST /api/ai/complaint-parses → 200 (not 201: this is a computation with a spend record, not a
  // client-addressable resource — there is no GET by id and no Location header).
  parseComplaint = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(ComplaintParseRequestDto, req.body);
      const result = await this.ai.parseComplaint(this.callerFrom(req), dto);
      sendSuccess(res, ComplaintParseDto.from(result.inference, result.specialty));
    } catch (err) {
      // A daily-quota rejection carries Retry-After to the next UTC midnight (budgets reset there),
      // so a client backs off usefully instead of hammering. Set on the way out because the guard
      // that raises it lives in the service, not in middleware.
      if (err === AiDailyTokenBudgetExceededError && !res.headersSent) {
        res.setHeader('Retry-After', String(secondsUntilUtcMidnight()));
      }
      next(err);
    }
  };

  // GET /api/ai/inferences → the caller's OWN history, cursor-paginated.
  listInferences = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = await validateBody(AiInferenceQueryDto, req.query);
      const page = await this.ai.listOwn(this.callerFrom(req), query);
      sendPaginated(res, page.data.map(AiInferenceDto.from), page.meta);
    } catch (err) {
      next(err);
    }
  };

  // The acting principal, from the verified token only. `authenticate` guarantees `req.user`; the
  // fallback keeps the type honest without inventing an identity (a 0 id matches no row).
  private callerFrom(req: Request): AiCaller {
    return {
      userId: req.user?.userId ?? 0,
      ...(req.correlationId ? {correlationId: req.correlationId} : {}),
    };
  }
}
