import type {NextFunction, Request, Response} from 'express';
import {isUUID} from 'class-validator';
import jwt from 'jsonwebtoken';
import {inject, injectable} from 'tsyringe';
import {container} from '../../../lib/di/container';
import {sendPaginated, sendSuccess} from '../../../lib/http/response';
import {validateBody} from '../../../lib/validation/validate';
import {PATIENT_TOKENS} from '../tokens';
import {PatientUpdateDto} from '../dto/patient-update.dto';
import {PatientResponseDto} from '../dto/patient-response.dto';
import {PatientProfileNotFoundError, RecordsListingNotImplementedError} from '../errors';
import type {PatientService} from '../service/patient.service';
import type {PatientCaller, RecordsPort} from '../types';

// Read the caller as the verified JWT subject — `authenticate` has already populated req.user
// (CLAUDE.md §14). `userId` is Identity's numeric internal id; `role` drives the doctor branch.
function callerOf(req: Request): PatientCaller {
  return {userId: req.user!.userId, role: req.user!.role};
}

// Non-authoritative timezone fallback read from the already-verified access-token cookie (spec
// §4 rule 2 — used only to seed a create when the body omits tz). Decoded (not re-verified):
// `authenticate` already verified the signature, and the tz is a hint the user could set anyway.
function jwtTimezoneOf(req: Request): string | undefined {
  const token = req.cookies?.access_token as string | undefined;
  if (!token) return undefined;
  const claims = jwt.decode(token);
  if (claims && typeof claims === 'object') {
    const tz = (claims as Record<string, unknown>).timezone ?? (claims as Record<string, unknown>).tz;
    if (typeof tz === 'string') return tz;
  }
  return undefined;
}

// Patient endpoints (spec §3). Each: resolve caller from the token → validate → call service →
// map to DTO → send. Controllers return DTOs, never entities. `catch(err){next(err)}` funnels
// AppErrors into the platform error envelope.
@injectable()
export class PatientController {
  constructor(@inject(PATIENT_TOKENS.PatientService) private readonly patientService: PatientService) {}

  // GET /patients/me — own profile; 404 before the first upsert.
  getMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const profile = await this.patientService.getOwnProfile(req.user!.userId);
      sendSuccess(res, PatientResponseDto.from(profile));
    } catch (err) {
      next(err);
    }
  };

  // PATCH /patients/me — lazy upsert; 200 on both create and update.
  updateMe = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await validateBody(PatientUpdateDto, req.body);
      const profile = await this.patientService.upsertOwnProfile(req.user!.userId, {
        ...dto,
        jwtTimezone: jwtTimezoneOf(req),
      });
      sendSuccess(res, PatientResponseDto.from(profile));
    } catch (err) {
      next(err);
    }
  };

  // GET /patients/{id} — self or a doctor who consulted this patient; cross-owner → 404.
  getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = this.requireUuid(req.params.id);
      const profile = await this.patientService.getProfileForReader(id, callerOf(req));
      sendSuccess(res, PatientResponseDto.from(profile));
    } catch (err) {
      next(err);
    }
  };

  // GET /patients/{id}/records — access checked here (self or assigned doctor; cross-owner → 404),
  // then the listing is delegated to the US5 RECORDS_PORT. Until US5 binds it, respond 501.
  getRecords = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = this.requireUuid(req.params.id);
      const target = await this.patientService.assertRecordAccess(id, callerOf(req));

      if (!container.isRegistered(PATIENT_TOKENS.RecordsPort)) {
        throw RecordsListingNotImplementedError;
      }
      const recordsPort = container.resolve<RecordsPort>(PATIENT_TOKENS.RecordsPort);
      const limit = this.parseLimit(req.query.limit);
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const page = await recordsPort.listForPatient({
        patientId: target.id,
        actorUserId: req.user!.userId,
        cursor,
        limit,
      });
      sendPaginated(res, page.data, page.meta);
    } catch (err) {
      next(err);
    }
  };

  // The path {id} is an external public_id (UUID). A malformed id can never match a real row and
  // must not reach the UUID column — 404 (not 400) keeps the not-leaking posture (spec §4 rule 5).
  private requireUuid(raw: string | string[] | undefined): string {
    const id = typeof raw === 'string' ? raw : '';
    if (!isUUID(id, '4')) throw PatientProfileNotFoundError;
    return id;
  }

  // Cursor page size (CLAUDE.md §9): default 20, clamped to [1, 100].
  private parseLimit(raw: unknown): number {
    const n = typeof raw === 'string' ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < 1) return 20;
    return Math.min(n, 100);
  }
}
