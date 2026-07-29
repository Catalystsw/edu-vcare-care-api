import {ConsultationsService} from '../../../src/app/consultations/service/consultation.service';
import {Consultation} from '../../../src/app/consultations/entity/consultation.entity';
import {ConsultationStatus} from '../../../src/app/consultations/enums';
import {
  ConsultationNotFoundError,
  ConsultationTypeNotFoundError,
  DoctorNotEligibleError,
  EmailNotVerifiedError,
  ForbiddenError,
  InvalidTransitionError,
  NoShowTooEarlyError,
  OutsidePolicyWindowError,
  OutsideSessionWindowError,
  PatientTimezoneRequiredError,
  RuleViolationError,
  SlotUnavailableError,
} from '../../../src/app/consultations/errors';
import {ConsultationType} from '../../../src/app/schedules/entity/consultation-type.entity';
import {DoctorProfile} from '../../../src/app/doctors/entity/doctor-profile.entity';
import {PatientProfile} from '../../../src/app/patients/entity/patient-profile.entity';
import {VerificationStatus} from '../../../src/app/doctors/enums';
import {AppError} from '../../../src/lib/error/AppError';
import type {DoctorsService} from '../../../src/app/doctors/service/doctors.service';
import type {ScheduleService} from '../../../src/app/schedules/service/schedule.service';
import type {PatientService} from '../../../src/app/patients/service/patient.service';
import type {IdentityClient} from '../../../src/lib/identity-client/identity-client';
import type {Logger} from '../../../src/lib/logger/logger';
import * as repo from '../../../src/app/consultations/repository/consultation.repository';
import {db} from '../../../src/lib/knex/knex';
import {addTime} from '../../../src/pkg/utils/time';

// Unit: isolate ConsultationsService; mock the repository, the doctors/schedules/patients seams,
// IdentityClient, the knex transaction, redis, and the pure working-hours guard (CLAUDE.md §12 —
// mocks live only here). Covers every §4 booking + lifecycle business rule.
jest.mock('../../../src/app/consultations/repository/consultation.repository');
jest.mock('../../../src/lib/knex/knex', () => ({db: {transaction: jest.fn()}}));
jest.mock('../../../src/lib/redis/redis', () => ({redis: {incr: jest.fn().mockResolvedValue(1)}}));
jest.mock('../../../src/app/consultations/schedule-window', () => {
  const actual = jest.requireActual('../../../src/app/consultations/schedule-window');
  return {...actual, isWithinWorkingHours: jest.fn(() => true)};
});

import {isWithinWorkingHours} from '../../../src/app/consultations/schedule-window';

const withinWorkingHours = isWithinWorkingHours as jest.MockedFunction<typeof isWithinWorkingHours>;
const insertConsultation = repo.insertConsultation as jest.MockedFunction<typeof repo.insertConsultation>;
const lockByPublicId = repo.lockByPublicId as jest.MockedFunction<typeof repo.lockByPublicId>;
const findByPublicId = repo.findByPublicId as jest.MockedFunction<typeof repo.findByPublicId>;
const updateConsultation = repo.updateConsultation as jest.MockedFunction<typeof repo.updateConsultation>;
const listForParticipant = repo.listForParticipant as jest.MockedFunction<typeof repo.listForParticipant>;
const dbTransaction = (db as unknown as {transaction: jest.Mock}).transaction;

const DOCTOR_USER_ID = 500;
const PATIENT_USER_ID = 900;
const DOCTOR_PROFILE_ID = 10;
const PATIENT_PROFILE_ID = 20;
const TYPE_ID = 3;

function makeTrx() {
  return {commit: jest.fn().mockResolvedValue(undefined), rollback: jest.fn().mockResolvedValue(undefined)};
}

function doctorProfile(overrides: Partial<DoctorProfile> = {}): DoctorProfile {
  return new DoctorProfile({
    id: DOCTOR_PROFILE_ID,
    publicId: 'doc-pub',
    userId: DOCTOR_USER_ID,
    currency: 'USD',
    timezone: 'UTC',
    verificationStatus: VerificationStatus.Verified,
    isAcceptingPatients: true,
    ...overrides,
  });
}

function patientProfile(overrides: Partial<PatientProfile> = {}): PatientProfile {
  return new PatientProfile({
    id: PATIENT_PROFILE_ID,
    publicId: 'pat-pub',
    userId: PATIENT_USER_ID,
    timezone: 'Africa/Cairo',
    ...overrides,
  });
}

function consultationType(overrides: Partial<ConsultationType> = {}): ConsultationType {
  return new ConsultationType({
    id: TYPE_ID,
    publicId: 'type-pub',
    doctorId: DOCTOR_PROFILE_ID,
    name: 'Follow-up',
    durationMinutes: 30,
    price: 5000,
    ...overrides,
  });
}

function consultation(overrides: Partial<Consultation> = {}): Consultation {
  const startsAt = overrides.startsAt ?? addTime(3, 'd');
  return new Consultation({
    id: 1,
    publicId: 'cons-pub',
    doctorId: DOCTOR_PROFILE_ID,
    patientId: PATIENT_PROFILE_ID,
    typeId: TYPE_ID,
    startsAt,
    endsAt: addTime(30, 'm', startsAt),
    durationMinutes: 30,
    priceAmount: 5000,
    currency: 'USD',
    status: ConsultationStatus.Booked,
    complaintText: null,
    patientTimezone: 'Africa/Cairo',
    meetingUrl: null,
    joinedAt: null,
    cancelReason: null,
    cancelledBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    doctorPublicId: 'doc-pub',
    patientPublicId: 'pat-pub',
    typePublicId: 'type-pub',
    doctorUserId: DOCTOR_USER_ID,
    patientUserId: PATIENT_USER_ID,
    ...overrides,
  });
}

let doctors: jest.Mocked<DoctorsService>;
let schedules: jest.Mocked<ScheduleService>;
let patients: jest.Mocked<PatientService>;
let identity: jest.Mocked<IdentityClient>;
let logger: Logger;
let service: ConsultationsService;

// The acting principals.
const patientCaller = {userId: PATIENT_USER_ID, role: 'patient', status: 'active'};
const doctorCaller = {userId: DOCTOR_USER_ID, role: 'doctor', status: 'active'};
const adminCaller = {userId: 7, role: 'admin', status: 'active'};
const strangerCaller = {userId: 4242, role: 'patient', status: 'active'};

const NOT_FOUND = new AppError('PatientProfileNotFound', 404);

beforeEach(() => {
  jest.clearAllMocks();
  withinWorkingHours.mockReturnValue(true);
  dbTransaction.mockResolvedValue(makeTrx());

  doctors = {
    getByPublicId: jest.fn().mockResolvedValue(doctorProfile()),
    // by default the acting user owns NO doctor profile (patient path); overridden per test.
    getProfileByUserId: jest.fn().mockResolvedValue(null),
  } as unknown as jest.Mocked<DoctorsService>;

  schedules = {
    getConsultationType: jest.fn().mockResolvedValue(consultationType()),
    getWorkingHours: jest.fn().mockResolvedValue([]),
    getExceptions: jest.fn().mockResolvedValue({data: [], meta: {nextCursor: null, hasMore: false, count: 0}}),
  } as unknown as jest.Mocked<ScheduleService>;

  patients = {
    getOwnProfile: jest.fn().mockResolvedValue(patientProfile()),
  } as unknown as jest.Mocked<PatientService>;

  identity = {hydrateUsers: jest.fn().mockResolvedValue(new Map())} as unknown as jest.Mocked<IdentityClient>;
  logger = {error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn()} as unknown as Logger;

  service = new ConsultationsService(doctors, schedules, patients, identity, logger);
});

// Route the participation resolver: a patient caller owns the patient profile, no doctor profile.
function actAsPatientParticipant() {
  patients.getOwnProfile.mockResolvedValue(patientProfile());
  doctors.getProfileByUserId.mockResolvedValue(null);
}
// A doctor caller owns the doctor profile, no patient profile.
function actAsDoctorParticipant() {
  doctors.getProfileByUserId.mockResolvedValue(doctorProfile());
  patients.getOwnProfile.mockRejectedValue(NOT_FOUND);
}
// A stranger owns neither.
function actAsStranger() {
  doctors.getProfileByUserId.mockResolvedValue(null);
  patients.getOwnProfile.mockRejectedValue(NOT_FOUND);
}

// ============================ Booking (spec §4.1) ============================
describe('book', () => {
  const input = {doctorId: 'doc-pub', typeId: 'type-pub', startsAt: addTime(3, 'd').toISOString()};

  it('inserts a booked consultation, snapshotting duration/price/currency/patient-tz (rules 6)', async () => {
    insertConsultation.mockResolvedValue(consultation());
    const view = await service.book(patientCaller, input);

    expect(view.consultation.status).toBe(ConsultationStatus.Booked);
    const arg = insertConsultation.mock.calls[0][0];
    expect(arg.durationMinutes).toBe(30); // from the type (rule 6)
    expect(arg.priceAmount).toBe(5000); // from the type
    expect(arg.currency).toBe('USD'); // from the doctor
    expect(arg.patientTimezone).toBe('Africa/Cairo'); // from the patient
    expect(arg.status).toBe(ConsultationStatus.Booked);
    // ends_at = starts_at + duration snapshot.
    expect(arg.endsAt.getTime() - arg.startsAt.getTime()).toBe(30 * 60 * 1000);
    expect(view.revealMeetingUrl).toBe(false);
  });

  it('maps the exclusion-constraint violation (23P01) to 409 SlotUnavailable (rule 1)', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    insertConsultation.mockRejectedValue({code: '23P01'});
    await expect(service.book(patientCaller, input)).rejects.toBe(SlotUnavailableError);
    expect(trx.rollback).toHaveBeenCalled();
  });

  it('rejects a non-active (unverified email) caller with 403 EmailNotVerified (rule 3)', async () => {
    await expect(
      service.book({...patientCaller, status: 'pending'}, input),
    ).rejects.toBe(EmailNotVerifiedError);
    expect(insertConsultation).not.toHaveBeenCalled();
  });

  it('rejects an ineligible doctor with 403 DoctorNotEligible (rule 2)', async () => {
    doctors.getByPublicId.mockResolvedValue(doctorProfile({isAcceptingPatients: false}));
    await expect(service.book(patientCaller, input)).rejects.toBe(DoctorNotEligibleError);
  });

  it('rejects an unverified doctor with 403 DoctorNotEligible (rule 2)', async () => {
    doctors.getByPublicId.mockResolvedValue(doctorProfile({verificationStatus: VerificationStatus.Pending}));
    await expect(service.book(patientCaller, input)).rejects.toBe(DoctorNotEligibleError);
  });

  it('rejects an unknown consultation type with 422 ConsultationTypeNotFound', async () => {
    schedules.getConsultationType.mockResolvedValue(null);
    await expect(service.book(patientCaller, input)).rejects.toBe(ConsultationTypeNotFoundError);
  });

  it('rejects a past start with 422 RuleViolation (rule 4)', async () => {
    await expect(
      service.book(patientCaller, {...input, startsAt: addTime(-1, 'h').toISOString()}),
    ).rejects.toBe(RuleViolationError);
  });

  it('rejects a start beyond the 60-day horizon with 422 RuleViolation (rule 4)', async () => {
    await expect(
      service.book(patientCaller, {...input, startsAt: addTime(61, 'd').toISOString()}),
    ).rejects.toBe(RuleViolationError);
  });

  it('rejects a start outside working hours in the doctor tz with 422 RuleViolation (rule 5)', async () => {
    withinWorkingHours.mockReturnValue(false);
    await expect(service.book(patientCaller, input)).rejects.toBe(RuleViolationError);
  });

  it('requires a patient timezone: no profile → 422 PatientTimezoneRequired (rule 7)', async () => {
    patients.getOwnProfile.mockRejectedValue(NOT_FOUND);
    await expect(service.book(patientCaller, input)).rejects.toBe(PatientTimezoneRequiredError);
  });
});

// ============================ join (spec §4.2 rule 12) ============================
describe('join', () => {
  beforeEach(actAsPatientParticipant);

  it('booked → waiting inside the session window, revealing the meeting_url', async () => {
    const c = consultation({startsAt: addTime(-1, 'm'), endsAt: addTime(29, 'm'), meetingUrl: 'https://vid'});
    lockByPublicId.mockResolvedValue(c);
    updateConsultation.mockResolvedValue(consultation({status: ConsultationStatus.Waiting, joinedAt: new Date(), meetingUrl: 'https://vid'}));

    const view = await service.join(patientCaller, 'cons-pub');
    expect(updateConsultation.mock.calls[0][1]).toMatchObject({status: ConsultationStatus.Waiting});
    expect(updateConsultation.mock.calls[0][1].joinedAt).toBeInstanceOf(Date);
    expect(view.revealMeetingUrl).toBe(true);
  });

  it('rejects a join outside the session window with 422 OutsideSessionWindow', async () => {
    lockByPublicId.mockResolvedValue(consultation({startsAt: addTime(2, 'h'), endsAt: addTime(2.5, 'h')}));
    await expect(service.join(patientCaller, 'cons-pub')).rejects.toBe(OutsideSessionWindowError);
  });

  it('rejects a join from a non-booked state with 422 InvalidTransition', async () => {
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Waiting, startsAt: addTime(-1, 'm'), endsAt: addTime(29, 'm')}));
    await expect(service.join(patientCaller, 'cons-pub')).rejects.toBe(InvalidTransitionError);
  });

  it('a non-participant gets 404, never 403', async () => {
    actAsStranger();
    lockByPublicId.mockResolvedValue(consultation({startsAt: addTime(-1, 'm'), endsAt: addTime(29, 'm')}));
    await expect(service.join(strangerCaller, 'cons-pub')).rejects.toBe(ConsultationNotFoundError);
  });
});

// ============================ start / complete (spec §4.2 rules 13-14) ============================
describe('start', () => {
  beforeEach(actAsDoctorParticipant);

  it('waiting → in_progress for the assigned doctor', async () => {
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Waiting}));
    updateConsultation.mockResolvedValue(consultation({status: ConsultationStatus.InProgress}));
    await service.start(doctorCaller, 'cons-pub');
    expect(updateConsultation.mock.calls[0][1]).toMatchObject({status: ConsultationStatus.InProgress});
  });

  it('rejects start from booked with 422 InvalidTransition', async () => {
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Booked}));
    await expect(service.start(doctorCaller, 'cons-pub')).rejects.toBe(InvalidTransitionError);
  });

  it('the patient (a participant, not the doctor) gets 403 Forbidden', async () => {
    actAsPatientParticipant();
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Waiting}));
    await expect(service.start(patientCaller, 'cons-pub')).rejects.toBe(ForbiddenError);
  });
});

describe('complete', () => {
  beforeEach(actAsDoctorParticipant);

  it('in_progress → completed for the assigned doctor', async () => {
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.InProgress}));
    updateConsultation.mockResolvedValue(consultation({status: ConsultationStatus.Completed}));
    await service.complete(doctorCaller, 'cons-pub');
    expect(updateConsultation.mock.calls[0][1]).toMatchObject({status: ConsultationStatus.Completed});
  });

  it('rejects complete from waiting with 422 InvalidTransition', async () => {
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Waiting}));
    await expect(service.complete(doctorCaller, 'cons-pub')).rejects.toBe(InvalidTransitionError);
  });
});

// ============================ no-show (spec §4.2 rule 15) ============================
describe('noShow', () => {
  beforeEach(actAsDoctorParticipant);

  it('active → no_show after starts + grace', async () => {
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Booked, startsAt: addTime(-20, 'm'), endsAt: addTime(10, 'm')}));
    updateConsultation.mockResolvedValue(consultation({status: ConsultationStatus.NoShow}));
    await service.noShow(doctorCaller, 'cons-pub', 'patient never joined');
    expect(updateConsultation.mock.calls[0][1]).toMatchObject({status: ConsultationStatus.NoShow, cancelReason: 'patient never joined'});
  });

  it('waiting → no_show after starts + grace', async () => {
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Waiting, startsAt: addTime(-20, 'm'), endsAt: addTime(10, 'm')}));
    updateConsultation.mockResolvedValue(consultation({status: ConsultationStatus.NoShow}));
    await service.noShow(doctorCaller, 'cons-pub');
    expect(updateConsultation.mock.calls[0][1]).toMatchObject({status: ConsultationStatus.NoShow});
  });

  it('rejects a no-show before starts + grace with 422 NoShowTooEarly', async () => {
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Booked, startsAt: addTime(5, 'm'), endsAt: addTime(35, 'm')}));
    await expect(service.noShow(doctorCaller, 'cons-pub')).rejects.toBe(NoShowTooEarlyError);
  });

  it('rejects no_show once the doctor has started (in_progress) → 422 InvalidTransition', async () => {
    // A started consultation means the patient demonstrably showed; no_show is no longer valid even
    // though the grace period has elapsed (would previously have passed assertActive).
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.InProgress, startsAt: addTime(-20, 'm'), endsAt: addTime(10, 'm')}));
    await expect(service.noShow(doctorCaller, 'cons-pub')).rejects.toBe(InvalidTransitionError);
    expect(updateConsultation).not.toHaveBeenCalled();
  });
});

// ============================ terminal immutability (spec §4.2 rule 11) ============================
describe('terminal immutability', () => {
  beforeEach(actAsDoctorParticipant);

  it.each([ConsultationStatus.Completed, ConsultationStatus.Cancelled, ConsultationStatus.NoShow])(
    'every lifecycle PATCH on a %s row → 422 InvalidTransition',
    async (terminal) => {
      lockByPublicId.mockResolvedValue(consultation({status: terminal, startsAt: addTime(-1, 'm'), endsAt: addTime(29, 'm')}));
      await expect(service.start(doctorCaller, 'cons-pub')).rejects.toBe(InvalidTransitionError);
      await expect(service.complete(doctorCaller, 'cons-pub')).rejects.toBe(InvalidTransitionError);
      await expect(service.noShow(doctorCaller, 'cons-pub')).rejects.toBe(InvalidTransitionError);
      await expect(service.setMeetingLink(doctorCaller, 'cons-pub', 'https://v')).rejects.toBe(InvalidTransitionError);
    },
  );
});

// ============================ meeting-link (spec §4.2 rule 16) ============================
describe('setMeetingLink', () => {
  it('the assigned doctor stores the opaque url while active', async () => {
    actAsDoctorParticipant();
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Booked}));
    updateConsultation.mockResolvedValue(consultation({meetingUrl: 'https://vid'}));
    await service.setMeetingLink(doctorCaller, 'cons-pub', 'https://vid');
    expect(updateConsultation.mock.calls[0][1]).toMatchObject({meetingUrl: 'https://vid'});
  });

  it('the patient (not the assigned doctor) gets 403 Forbidden', async () => {
    actAsPatientParticipant();
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Booked}));
    await expect(service.setMeetingLink(patientCaller, 'cons-pub', 'https://vid')).rejects.toBe(ForbiddenError);
  });
});

// ============================ cancel + policy window (spec §4.3 rules 18-20) ============================
describe('cancel', () => {
  it('a patient cancelling OUTSIDE the policy window records reason + cancelledBy', async () => {
    actAsPatientParticipant();
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Booked, startsAt: addTime(3, 'h'), endsAt: addTime(3.5, 'h')}));
    updateConsultation.mockResolvedValue(consultation({status: ConsultationStatus.Cancelled}));
    await service.cancel(patientCaller, 'cons-pub', 'cannot make it');
    expect(updateConsultation.mock.calls[0][1]).toMatchObject({
      status: ConsultationStatus.Cancelled,
      cancelReason: 'cannot make it',
      cancelledBy: PATIENT_USER_ID,
    });
  });

  it('a patient cancelling INSIDE the policy window → 422 OutsidePolicyWindow (rule 19)', async () => {
    actAsPatientParticipant();
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Booked, startsAt: addTime(1, 'h'), endsAt: addTime(1.5, 'h')}));
    await expect(service.cancel(patientCaller, 'cons-pub', 'late')).rejects.toBe(OutsidePolicyWindowError);
  });

  it('an admin cancels INSIDE the policy window unrestricted (rule 20)', async () => {
    // admin owns neither profile.
    doctors.getProfileByUserId.mockResolvedValue(null);
    patients.getOwnProfile.mockRejectedValue(NOT_FOUND);
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Booked, startsAt: addTime(1, 'h'), endsAt: addTime(1.5, 'h')}));
    updateConsultation.mockResolvedValue(consultation({status: ConsultationStatus.Cancelled}));
    await service.cancel(adminCaller, 'cons-pub', 'admin cleanup');
    expect(updateConsultation.mock.calls[0][1]).toMatchObject({status: ConsultationStatus.Cancelled});
  });
});

// ============================ reschedule (spec §4.2 rule 17) ============================
describe('reschedule', () => {
  const newStart = addTime(4, 'd').toISOString();

  it('re-runs booking guards, recomputes ends_at from the snapshot, mutating ONLY the times', async () => {
    actAsPatientParticipant();
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Booked, startsAt: addTime(3, 'd'), endsAt: addTime(3, 'd')}));
    updateConsultation.mockResolvedValue(consultation({status: ConsultationStatus.Booked}));

    await service.reschedule(patientCaller, 'cons-pub', {startsAt: newStart});

    const patch = updateConsultation.mock.calls[0][1];
    // snapshot immutability (rule 24): no price/currency/duration/patientTimezone in the patch.
    expect(Object.keys(patch).sort()).toEqual(['endsAt', 'startsAt']);
    expect(patch.endsAt!.getTime() - patch.startsAt!.getTime()).toBe(30 * 60 * 1000);
  });

  it('maps an overlap on the new time (23P01) to 409 SlotUnavailable', async () => {
    actAsPatientParticipant();
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Booked, startsAt: addTime(3, 'd'), endsAt: addTime(3, 'd')}));
    updateConsultation.mockRejectedValue({code: '23P01'});
    await expect(service.reschedule(patientCaller, 'cons-pub', {startsAt: newStart})).rejects.toBe(SlotUnavailableError);
  });

  it('rejects rescheduling a terminal/in_progress row with 422 InvalidTransition', async () => {
    actAsPatientParticipant();
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.InProgress}));
    await expect(service.reschedule(patientCaller, 'cons-pub', {startsAt: newStart})).rejects.toBe(InvalidTransitionError);
  });

  it('a patient rescheduling inside the policy window → 422 OutsidePolicyWindow', async () => {
    actAsPatientParticipant();
    lockByPublicId.mockResolvedValue(consultation({status: ConsultationStatus.Booked, startsAt: addTime(1, 'h'), endsAt: addTime(1.5, 'h')}));
    await expect(service.reschedule(patientCaller, 'cons-pub', {startsAt: newStart})).rejects.toBe(OutsidePolicyWindowError);
  });
});

// ============================ reads (spec §4.4) ============================
describe('getForCaller', () => {
  it('returns the detail for a participant, gating the meeting_url outside the window', async () => {
    actAsPatientParticipant();
    findByPublicId.mockResolvedValue(consultation({startsAt: addTime(3, 'd'), endsAt: addTime(3, 'd'), meetingUrl: 'https://vid'}));
    const view = await service.getForCaller(patientCaller, 'cons-pub');
    expect(view.revealMeetingUrl).toBe(false); // outside the session window
  });

  it('a non-participant gets 404 ConsultationNotFound (never 403)', async () => {
    actAsStranger();
    findByPublicId.mockResolvedValue(consultation());
    await expect(service.getForCaller(strangerCaller, 'cons-pub')).rejects.toBe(ConsultationNotFoundError);
  });

  it('an unknown id → 404 ConsultationNotFound', async () => {
    findByPublicId.mockResolvedValue(null);
    await expect(service.getForCaller(patientCaller, 'nope')).rejects.toBe(ConsultationNotFoundError);
  });
});

describe('listMine', () => {
  it('scopes to the patient profile and best-effort hydrates counterparties (Case 2)', async () => {
    actAsPatientParticipant();
    listForParticipant.mockResolvedValue({data: [consultation()], meta: {nextCursor: null, hasMore: false, count: 1}});
    await service.listMine(patientCaller, {});
    expect(listForParticipant.mock.calls[0][0]).toMatchObject({column: 'patient_id', profileId: PATIENT_PROFILE_ID});
    expect(identity.hydrateUsers).toHaveBeenCalledWith([DOCTOR_USER_ID]);
  });

  it('a caller with no matching profile lists empty (no throw)', async () => {
    actAsStranger();
    const page = await service.listMine(strangerCaller, {});
    expect(page.data).toEqual([]);
    expect(listForParticipant).not.toHaveBeenCalled();
  });

  it('the list never fails when Identity hydration degrades', async () => {
    actAsPatientParticipant();
    listForParticipant.mockResolvedValue({data: [consultation()], meta: {nextCursor: null, hasMore: false, count: 1}});
    identity.hydrateUsers.mockResolvedValue(new Map()); // degrade, never fail
    const page = await service.listMine(patientCaller, {});
    expect(page.meta.count).toBe(1);
  });
});
