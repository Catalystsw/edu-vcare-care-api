import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {NotAuthenticatedError} from '../../../lib/auth/errors';
import {sendSuccess} from '../../../lib/http/response';
import {validateBody} from '../../../lib/validation/validate';
import {MedicalRecordAmendmentDto} from '../dto/medical-record-amendment-response.dto';
import {MedicalRecordCreateDto} from '../dto/medical-record-create.dto';
import {MedicalRecordDto} from '../dto/medical-record-response.dto';
import {MedicalRecordUpdateDto} from '../dto/medical-record-update.dto';
import {RecordAttachmentCreateDto} from '../dto/record-attachment-create.dto';
import {RecordAttachmentDto} from '../dto/record-attachment-response.dto';
import {UploadUrlRequestDto} from '../dto/upload-url-request.dto';
import {UploadUrlResponseDto} from '../dto/upload-url-response.dto';
import type {RecordsService} from '../service/records.service';
import {RECORDS_SERVICE} from '../tokens';
import type {AttachmentView, RecordCaller, RecordView} from '../types';

// Records controller (spec §3): validate → call service → map to DTO → sendSuccess; errors go to
// next(err). The acting principal (userId/role/status) is resolved server-side from the verified
// JWT (req.user); `{id}` path params are resource public_ids. The clinical DTO is emitted ONLY here,
// off the service's owner/assigned-doctor result — no admin/internal path reaches it (spec §4 rule 6).
@injectable()
export class RecordsController {
  constructor(@inject(RECORDS_SERVICE) private readonly records: RecordsService) {}

  private caller(req: Request): RecordCaller {
    if (!req.user) throw NotAuthenticatedError;
    return {userId: req.user.userId, role: req.user.role, status: req.user.status};
  }

  private recordDto(view: RecordView): MedicalRecordDto {
    return MedicalRecordDto.from(view.record, view.attachments.map(this.attachmentDto));
  }

  private attachmentDto(view: AttachmentView): RecordAttachmentDto {
    return RecordAttachmentDto.from(view.attachment, view.signedUrl);
  }

  // POST /consultations/{id}/record
  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(MedicalRecordCreateDto, req.body);
      const view = await this.records.createRecord(this.caller(req), String(req.params.id), dto);
      sendSuccess(res, this.recordDto(view), 201);
    } catch (err) {
      next(err);
    }
  };

  // GET /records/{id}
  detail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const view = await this.records.getRecordForCaller(this.caller(req), String(req.params.id));
      sendSuccess(res, this.recordDto(view));
    } catch (err) {
      next(err);
    }
  };

  // PATCH /records/{id}
  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(MedicalRecordUpdateDto, req.body);
      const view = await this.records.updateRecord(this.caller(req), String(req.params.id), dto);
      sendSuccess(res, this.recordDto(view));
    } catch (err) {
      next(err);
    }
  };

  // GET /records/{id}/amendments — plain array, newest first (spec §3.2; PRD #7).
  amendments = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const amendments = await this.records.listAmendments(this.caller(req), String(req.params.id));
      sendSuccess(res, amendments.map(MedicalRecordAmendmentDto.from));
    } catch (err) {
      next(err);
    }
  };

  // POST /records/{id}/attachments/upload-url
  uploadUrl = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(UploadUrlRequestDto, req.body);
      const result = await this.records.createUploadUrl(this.caller(req), String(req.params.id), dto);
      sendSuccess(res, UploadUrlResponseDto.from(result));
    } catch (err) {
      next(err);
    }
  };

  // POST /records/{id}/attachments
  addAttachment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(RecordAttachmentCreateDto, req.body);
      const view = await this.records.addAttachment(this.caller(req), String(req.params.id), dto);
      sendSuccess(res, this.attachmentDto(view), 201);
    } catch (err) {
      next(err);
    }
  };

  // DELETE /records/{id}/attachments/{aid} — 204, no body.
  removeAttachment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await this.records.removeAttachment(this.caller(req), String(req.params.id), String(req.params.aid));
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  };
}
