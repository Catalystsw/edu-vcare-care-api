import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {NotAuthenticatedError} from '../../../lib/auth/errors';
import {sendPaginated, sendSuccess} from '../../../lib/http/response';
import {validateBody} from '../../../lib/validation/validate';
import {ConsultationTypeCreateDto} from '../dto/consultation-type-create.dto';
import {ConsultationTypeUpdateDto} from '../dto/consultation-type-update.dto';
import {ConsultationTypeDto} from '../dto/consultation-type-response.dto';
import {ScheduleExceptionCreateDto} from '../dto/schedule-exception-create.dto';
import {ScheduleExceptionQueryDto} from '../dto/schedule-exception-query.dto';
import {ScheduleExceptionDto} from '../dto/schedule-exception-response.dto';
import {WorkingHoursReplaceDto} from '../dto/working-hours-replace.dto';
import {WorkingHourDto} from '../dto/working-hour-response.dto';
import type {ScheduleService} from '../service/schedule.service';
import {SCHEDULES_SERVICE} from '../tokens';

// Schedules self-service controller (spec §3): validate → call service → map to DTO →
// sendSuccess/sendPaginated; errors go to next(err). Ownership is resolved server-side in the
// service from req.user.userId (the verified JWT subject); no owner id is ever accepted from the
// client. `{id}` path params are resource public_ids (spec §3).
@injectable()
export class SchedulesController {
  constructor(@inject(SCHEDULES_SERVICE) private readonly schedules: ScheduleService) {}

  private userId(req: Request): number {
    if (!req.user) {
      throw NotAuthenticatedError;
    }
    return req.user.userId;
  }

  getWorkingHours = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const hours = await this.schedules.getMyWorkingHours(this.userId(req));
      sendSuccess(res, hours.map(WorkingHourDto.from));
    } catch (err) {
      next(err);
    }
  };

  replaceWorkingHours = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(WorkingHoursReplaceDto, req.body);
      const hours = await this.schedules.replaceMyWorkingHours(this.userId(req), dto);
      sendSuccess(res, hours.map(WorkingHourDto.from));
    } catch (err) {
      next(err);
    }
  };

  listExceptions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = await validateBody(ScheduleExceptionQueryDto, req.query);
      const page = await this.schedules.listMyExceptions(this.userId(req), query);
      sendPaginated(res, page.data.map(ScheduleExceptionDto.from), page.meta);
    } catch (err) {
      next(err);
    }
  };

  createException = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(ScheduleExceptionCreateDto, req.body);
      const exception = await this.schedules.createMyException(this.userId(req), dto);
      sendSuccess(res, ScheduleExceptionDto.from(exception), 201);
    } catch (err) {
      next(err);
    }
  };

  deleteException = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.schedules.deleteMyException(this.userId(req), String(req.params.id));
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };

  listConsultationTypes = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const types = await this.schedules.listMyConsultationTypes(this.userId(req));
      sendSuccess(res, types.map(ConsultationTypeDto.from));
    } catch (err) {
      next(err);
    }
  };

  createConsultationType = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(ConsultationTypeCreateDto, req.body);
      const type = await this.schedules.createMyConsultationType(this.userId(req), dto);
      sendSuccess(res, ConsultationTypeDto.from(type), 201);
    } catch (err) {
      next(err);
    }
  };

  updateConsultationType = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(ConsultationTypeUpdateDto, req.body);
      const type = await this.schedules.updateMyConsultationType(this.userId(req), String(req.params.id), dto);
      sendSuccess(res, ConsultationTypeDto.from(type));
    } catch (err) {
      next(err);
    }
  };
}
