import type {NextFunction, Request, Response} from 'express';
import {InternalController} from '../../../src/app/internal/controller/internal.controller';
import {InternalDoctorSummaryResponseDto} from '../../../src/app/internal/dto/internal-doctor-summary.response.dto';
import {DoctorProfile} from '../../../src/app/doctors/entity/doctor-profile.entity';
import {VerificationStatus} from '../../../src/app/doctors/enums';
import {DoctorProfileNotFoundError} from '../../../src/app/doctors/errors';
import type {InternalService} from '../../../src/app/internal/service/internal.service';
import type {DoctorSummaryView} from '../../../src/app/internal/types';

// Unit: isolate InternalController, mock InternalService. Covers path-param handling, the DTO
// mapping, non-clinical key-set (rule 4), and never trusting a header for identity (rule 6).
const CONTRACT_KEYS = [
  'userId',
  'doctorId',
  'headline',
  'verificationStatus',
  'isAcceptingPatients',
  'specialties',
  'consultationFee',
  'currency',
].sort();

function makeProfile(): DoctorProfile {
  return new DoctorProfile({
    id: 10,
    publicId: 'doc-public-10',
    userId: 55,
    headline: 'Cardiologist',
    bio: 'sensitive note — must not surface',
    yearsExperience: 8,
    languages: ['en'],
    consultationFee: 5000,
    currency: 'USD',
    defaultSlotMinutes: 30,
    timezone: 'Europe/London',
    verificationStatus: VerificationStatus.Verified,
    isAcceptingPatients: true,
    createdAt: new Date('2026-07-28T10:00:00Z'),
    updatedAt: new Date('2026-07-28T10:00:00Z'),
    deletedAt: null,
  });
}

function makeRes(): {res: Response; json: jest.Mock; status: jest.Mock} {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({json});
  const res = {status} as unknown as Response;
  return {res, json, status};
}

function build(view?: DoctorSummaryView): {controller: InternalController; getDoctorSummary: jest.Mock} {
  const getDoctorSummary = jest.fn();
  if (view) getDoctorSummary.mockResolvedValue(view);
  const service = {getDoctorSummary} as unknown as InternalService;
  return {controller: new InternalController(service), getDoctorSummary};
}

describe('InternalController.getDoctorSummary (unit)', () => {
  // Rules 3 & 4 — valid lookup returns the summary with EXACTLY the contract (non-clinical) key-set.
  it('returns the non-clinical summary DTO with exactly the contract key-set', async () => {
    const view: DoctorSummaryView = {profile: makeProfile(), specialtyNames: ['Cardiology']};
    const {controller, getDoctorSummary} = build(view);
    const {res, json, status} = makeRes();
    const next = jest.fn();

    await controller.getDoctorSummary(
      {params: {userId: '55'}} as unknown as Request,
      res,
      next as unknown as NextFunction,
    );

    expect(getDoctorSummary).toHaveBeenCalledWith(55);
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(200);
    const body = json.mock.calls[0][0];
    expect(body.success).toBe(true);
    // Non-clinical key-set: EXACTLY the contract fields — no bio, no clinical/derivable value.
    expect(Object.keys(body.data).sort()).toEqual(CONTRACT_KEYS);
    expect(body.data).toMatchObject({
      userId: 55,
      doctorId: 'doc-public-10',
      verificationStatus: 'verified',
      isAcceptingPatients: true,
      specialties: ['Cardiology'],
      consultationFee: 5000,
      currency: 'USD',
    });
    expect(body.data).not.toHaveProperty('bio');
    expect(body.data).not.toHaveProperty('id'); // internal numeric id never transits
  });

  // Rule 6 — identity/subject comes from the path param, NEVER a caller-supplied header.
  it('resolves the subject from the {userId} path param, ignoring any X-User-Id header', async () => {
    const view: DoctorSummaryView = {profile: makeProfile(), specialtyNames: []};
    const {controller, getDoctorSummary} = build(view);
    const {res} = makeRes();

    await controller.getDoctorSummary(
      {params: {userId: '55'}, headers: {'x-user-id': '999'}} as unknown as Request,
      res,
      jest.fn() as unknown as NextFunction,
    );

    expect(getDoctorSummary).toHaveBeenCalledWith(55); // path param, not the 999 header
  });

  // Rule 5 (malformed id half) — a non-integer / <= 0 id is 404 without hitting the service.
  it.each([['abc'], ['0'], ['-5'], ['1.5']])(
    'treats a malformed id %s as DoctorProfileNotFound (404) without calling the service',
    async (raw) => {
      const {controller, getDoctorSummary} = build();
      const next = jest.fn();

      await controller.getDoctorSummary(
        {params: {userId: raw}} as unknown as Request,
        makeRes().res,
        next as unknown as NextFunction,
      );

      expect(getDoctorSummary).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(DoctorProfileNotFoundError);
    },
  );

  // Rule 5 — a service NotFound is forwarded to the error handler.
  it('forwards DoctorProfileNotFound from the service to next()', async () => {
    const {controller, getDoctorSummary} = build();
    getDoctorSummary.mockRejectedValue(DoctorProfileNotFoundError);
    const next = jest.fn();

    await controller.getDoctorSummary(
      {params: {userId: '404'}} as unknown as Request,
      makeRes().res,
      next as unknown as NextFunction,
    );

    expect(next).toHaveBeenCalledWith(DoctorProfileNotFoundError);
  });

  // DTO guard (rule 4, defense-in-depth) — from() cannot emit a clinical key even if handed one.
  it('DTO.from exposes only the contract key-set', () => {
    const dto = InternalDoctorSummaryResponseDto.from(makeProfile(), ['Cardiology']);
    expect(Object.keys(dto as unknown as Record<string, unknown>).sort()).toEqual(CONTRACT_KEYS);
  });
});
