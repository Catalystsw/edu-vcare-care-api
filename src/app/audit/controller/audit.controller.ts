import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {TOKENS} from '../../../lib/di/tokens';
import {sendPaginated} from '../../../lib/http/response';
import {validateBody} from '../../../lib/validation/validate';
import {AuditLogQueryDto} from '../dto/audit-log-query.dto';
import {AuditLogResponseDto} from '../dto/audit-log-response.dto';
import type {AuditService} from '../service/audit.service';

// GET /audit-logs (spec §3). validate query → service.list → map to DTO → sendPaginated.
// Auth (authenticate + restrictTo('admin')) is enforced by the route middleware.
@injectable()
export class AuditController {
  constructor(@inject(TOKENS.AuditService) private readonly auditService: AuditService) {}

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = await validateBody(AuditLogQueryDto, req.query);
      const page = await this.auditService.list(query);
      const data = page.data.map(AuditLogResponseDto.from);
      sendPaginated(res, data, page.meta);
    } catch (err) {
      next(err);
    }
  };
}
