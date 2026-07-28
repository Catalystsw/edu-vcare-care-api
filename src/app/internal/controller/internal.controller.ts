import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {DoctorProfileNotFoundError} from '../../doctors/errors';
import {sendSuccess} from '../../../lib/http/response';
import {InternalDoctorSummaryResponseDto} from '../dto/internal-doctor-summary.response.dto';
import type {InternalService} from '../service/internal.service';
import {INTERNAL_TOKENS} from '../tokens';

// Internal (S2S) HTTP surface (internal spec §3). Arrow-function methods (CLAUDE.md §5.6):
// parse path param → call service → map to response DTO → sendSuccess; catch → next(err). The
// `requireServiceToken` guard is wired by the route middleware; there is no user/RBAC here — the
// caller is a verified service, the `{userId}` param is the SUBJECT being looked up, never an
// authorization input, and is never taken from a header (spec §4.6).
@injectable()
export class InternalController {
  constructor(@inject(INTERNAL_TOKENS.InternalService) private readonly service: InternalService) {}

  // GET /internal/doctors/{userId}/summary — service-token only. Returns the non-clinical summary.
  getDoctorSummary = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      // The subject is Identity's numeric user id. A non-integer / <= 0 id is treated as
      // NOT FOUND (404) — the module does not distinguish a malformed id from a missing doctor,
      // to avoid an enumeration signal (spec §3, §4.5).
      const userId = Number(req.params.userId);
      if (!Number.isInteger(userId) || userId <= 0) {
        throw DoctorProfileNotFoundError;
      }

      const {profile, specialtyNames} = await this.service.getDoctorSummary(userId);
      sendSuccess(res, InternalDoctorSummaryResponseDto.from(profile, specialtyNames));
    } catch (err) {
      next(err);
    }
  };
}
