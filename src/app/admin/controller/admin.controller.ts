import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {NotAuthenticatedError} from '../../../lib/auth/errors';
import {sendPaginated, sendSuccess} from '../../../lib/http/response';
import {validateBody} from '../../../lib/validation/validate';
import {DoctorApplicationResponseDto} from '../../doctors/dto/doctor-application-response.dto';
import {DoctorResponseDto} from '../../doctors/dto/doctor-response.dto';
import {AdminApplicationListItemDto} from '../dto/admin-application-list-item.dto';
import {AdminApplicationsQueryDto} from '../dto/admin-applications-query.dto';
import {AdminReviewDecisionDto, RejectDecisionDto} from '../dto/admin-review-decision.dto';
import {SuspendRequestDto} from '../dto/suspend-request.dto';
import type {AdminService} from '../service/admin.service';
import {ADMIN_SERVICE} from '../tokens';

// Admin verification & suspension controller (spec §3): validate → call service → map to DTO →
// sendSuccess/sendPaginated; errors go to next(err). Auth (authenticate + restrictTo('admin')) is
// enforced by the route middleware. `adminUserId` is read from the verified JWT subject
// (req.user.userId), never from client input (spec §6).
@injectable()
export class AdminController {
  constructor(@inject(ADMIN_SERVICE) private readonly admin: AdminService) {}

  private adminUserId(req: Request): number {
    if (!req.user) {
      throw NotAuthenticatedError;
    }
    return req.user.userId;
  }

  // The {id} path param is the target doctor_profiles.public_id (UUID). Narrowed to a string
  // (Express types it string | string[]); the service resolves/validates it (404 if unknown).
  private pathId(req: Request): string {
    return String(req.params.id);
  }

  listApplications = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = await validateBody(AdminApplicationsQueryDto, req.query);
      const page = await this.admin.listApplications(query, req.correlationId);
      const data = page.items.map(AdminApplicationListItemDto.from);
      sendPaginated(res, data, page.meta);
    } catch (err) {
      next(err);
    }
  };

  getApplication = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const application = await this.admin.getApplication(this.pathId(req));
      sendSuccess(res, DoctorApplicationResponseDto.from(application));
    } catch (err) {
      next(err);
    }
  };

  approve = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(AdminReviewDecisionDto, req.body ?? {});
      const application = await this.admin.approve(
        this.pathId(req),
        this.adminUserId(req),
        dto.note,
        req.correlationId,
      );
      sendSuccess(res, DoctorApplicationResponseDto.from(application));
    } catch (err) {
      next(err);
    }
  };

  reject = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(RejectDecisionDto, req.body ?? {});
      const application = await this.admin.reject(
        this.pathId(req),
        this.adminUserId(req),
        dto.note,
        req.correlationId,
      );
      sendSuccess(res, DoctorApplicationResponseDto.from(application));
    } catch (err) {
      next(err);
    }
  };

  suspend = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(SuspendRequestDto, req.body ?? {});
      const doctor = await this.admin.suspend(
        this.pathId(req),
        this.adminUserId(req),
        dto.reason,
        req.correlationId,
      );
      sendSuccess(res, DoctorResponseDto.from(doctor));
    } catch (err) {
      next(err);
    }
  };
}
