import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {NotAuthenticatedError} from '../../../lib/auth/errors';
import {sendPaginated, sendSuccess} from '../../../lib/http/response';
import {validateBody} from '../../../lib/validation/validate';
import {CalendarQueryDto} from '../dto/calendar-query.dto';
import {CancelRequestDto} from '../dto/cancel-request.dto';
import {ConsultationCreateDto} from '../dto/consultation-create.dto';
import {ConsultationDto} from '../dto/consultation-response.dto';
import {ConsultationsListQueryDto} from '../dto/consultations-list-query.dto';
import {MeetingLinkUpdateDto} from '../dto/meeting-link-update.dto';
import {NoShowRequestDto} from '../dto/no-show-request.dto';
import {RescheduleRequestDto} from '../dto/reschedule-request.dto';
import type {ConsultationsService} from '../service/consultation.service';
import {CONSULTATIONS_SERVICE} from '../tokens';
import type {ConsultationCaller} from '../types';

// Consultations controller (spec §3): validate → call service → map to DTO → sendSuccess/
// sendPaginated; errors go to next(err). The acting principal (userId/role/status) is resolved
// server-side from the verified JWT (req.user); `{id}` path params are consultation public_ids.
// meeting_url gating is decided by the service (revealMeetingUrl) and honored by the DTO.
@injectable()
export class ConsultationsController {
  constructor(@inject(CONSULTATIONS_SERVICE) private readonly consultations: ConsultationsService) {}

  private caller(req: Request): ConsultationCaller {
    if (!req.user) {
      throw NotAuthenticatedError;
    }
    return {userId: req.user.userId, role: req.user.role, status: req.user.status};
  }

  private id(req: Request): string {
    return String(req.params.id);
  }

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(ConsultationCreateDto, req.body);
      const view = await this.consultations.book(this.caller(req), dto);
      sendSuccess(res, ConsultationDto.from(view.consultation, view.revealMeetingUrl), 201);
    } catch (err) {
      next(err);
    }
  };

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = await validateBody(ConsultationsListQueryDto, req.query);
      const page = await this.consultations.listMine(this.caller(req), query);
      sendPaginated(res, page.data.map((c) => ConsultationDto.from(c)), page.meta);
    } catch (err) {
      next(err);
    }
  };

  waitingRoom = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = await validateBody(ConsultationsListQueryDto, req.query);
      const page = await this.consultations.listWaitingRoom(this.caller(req), query);
      sendPaginated(res, page.data.map((c) => ConsultationDto.from(c)), page.meta);
    } catch (err) {
      next(err);
    }
  };

  calendar = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = await validateBody(CalendarQueryDto, req.query);
      const page = await this.consultations.listCalendar(this.caller(req), query);
      sendPaginated(res, page.data.map((c) => ConsultationDto.from(c)), page.meta);
    } catch (err) {
      next(err);
    }
  };

  detail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const view = await this.consultations.getForCaller(this.caller(req), this.id(req));
      sendSuccess(res, ConsultationDto.from(view.consultation, view.revealMeetingUrl));
    } catch (err) {
      next(err);
    }
  };

  reschedule = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(RescheduleRequestDto, req.body);
      const view = await this.consultations.reschedule(this.caller(req), this.id(req), dto);
      sendSuccess(res, ConsultationDto.from(view.consultation, view.revealMeetingUrl));
    } catch (err) {
      next(err);
    }
  };

  cancel = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(CancelRequestDto, req.body);
      const view = await this.consultations.cancel(this.caller(req), this.id(req), dto.reason);
      sendSuccess(res, ConsultationDto.from(view.consultation, view.revealMeetingUrl));
    } catch (err) {
      next(err);
    }
  };

  setMeetingLink = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(MeetingLinkUpdateDto, req.body);
      const view = await this.consultations.setMeetingLink(this.caller(req), this.id(req), dto.meetingUrl);
      sendSuccess(res, ConsultationDto.from(view.consultation, view.revealMeetingUrl));
    } catch (err) {
      next(err);
    }
  };

  join = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const view = await this.consultations.join(this.caller(req), this.id(req));
      sendSuccess(res, ConsultationDto.from(view.consultation, view.revealMeetingUrl));
    } catch (err) {
      next(err);
    }
  };

  start = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const view = await this.consultations.start(this.caller(req), this.id(req));
      sendSuccess(res, ConsultationDto.from(view.consultation, view.revealMeetingUrl));
    } catch (err) {
      next(err);
    }
  };

  complete = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const view = await this.consultations.complete(this.caller(req), this.id(req));
      sendSuccess(res, ConsultationDto.from(view.consultation, view.revealMeetingUrl));
    } catch (err) {
      next(err);
    }
  };

  noShow = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(NoShowRequestDto, req.body);
      const view = await this.consultations.noShow(this.caller(req), this.id(req), dto.note);
      sendSuccess(res, ConsultationDto.from(view.consultation, view.revealMeetingUrl));
    } catch (err) {
      next(err);
    }
  };
}
