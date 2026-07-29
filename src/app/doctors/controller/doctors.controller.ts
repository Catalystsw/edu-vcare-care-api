import type {NextFunction, Request, Response} from 'express';
import {inject, injectable} from 'tsyringe';
import {NotAuthenticatedError} from '../../../lib/auth/errors';
import {sendSuccess} from '../../../lib/http/response';
import {validateBody} from '../../../lib/validation/validate';
import {DoctorApplyDto} from '../dto/doctor-apply.dto';
import {DoctorApplicationResponseDto} from '../dto/doctor-application-response.dto';
import {DoctorResponseDto} from '../dto/doctor-response.dto';
import {DoctorUpdateDto} from '../dto/doctor-update.dto';
import {UploadUrlRequestDto} from '../dto/upload-url-request.dto';
import {UploadUrlResponseDto} from '../dto/upload-url-response.dto';
import {VerificationDocumentCreateDto} from '../dto/verification-document-create.dto';
import {VerificationDocumentResponseDto} from '../dto/verification-document-response.dto';
import type {DoctorsService} from '../service/doctors.service';
import {DOCTORS_SERVICE} from '../tokens';

// Doctors onboarding + self-service controller (spec §3): validate → call service → map to DTO
// → sendSuccess; errors go to next(err). Ownership is resolved server-side in the service from
// req.user.userId (the verified JWT subject); no :id is ever accepted (spec §4.3, §6).
@injectable()
export class DoctorsController {
  constructor(@inject(DOCTORS_SERVICE) private readonly doctors: DoctorsService) {}

  // The verified numeric Identity user id (set by `authenticate`). Never trusts client input.
  private userId(req: Request): number {
    if (!req.user) {
      throw NotAuthenticatedError;
    }
    return req.user.userId;
  }

  apply = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(DoctorApplyDto, req.body);
      const profile = await this.doctors.apply(this.userId(req), dto);
      sendSuccess(res, DoctorResponseDto.from(profile), 201);
    } catch (err) {
      next(err);
    }
  };

  getMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const profile = await this.doctors.getMyProfile(this.userId(req));
      sendSuccess(res, DoctorResponseDto.from(profile));
    } catch (err) {
      next(err);
    }
  };

  updateMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(DoctorUpdateDto, req.body);
      const profile = await this.doctors.updateMyProfile(this.userId(req), dto);
      sendSuccess(res, DoctorResponseDto.from(profile));
    } catch (err) {
      next(err);
    }
  };

  createUploadUrl = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(UploadUrlRequestDto, req.body);
      const result = await this.doctors.createUploadUrl(this.userId(req), dto);
      sendSuccess(res, UploadUrlResponseDto.from(result));
    } catch (err) {
      next(err);
    }
  };

  recordDocument = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(VerificationDocumentCreateDto, req.body);
      const {document, signedUrl} = await this.doctors.recordDocument(this.userId(req), dto);
      sendSuccess(res, VerificationDocumentResponseDto.from(document, signedUrl), 201);
    } catch (err) {
      next(err);
    }
  };

  getApplication = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const application = await this.doctors.getMyApplication(this.userId(req));
      sendSuccess(res, DoctorApplicationResponseDto.from(application));
    } catch (err) {
      next(err);
    }
  };
}
