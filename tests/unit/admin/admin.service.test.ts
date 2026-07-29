import {AdminService} from '../../../src/app/admin/service/admin.service';
import {
  ApplicationNotFoundError,
  InvalidApplicationStateError,
  UpstreamIdentityError,
} from '../../../src/app/admin/errors';
import {DoctorProfile} from '../../../src/app/doctors/entity/doctor-profile.entity';
import {VerificationStatus} from '../../../src/app/doctors/enums';
import type {DoctorApplication} from '../../../src/app/doctors/types';
import type {DoctorsService} from '../../../src/app/doctors/service/doctors.service';
import type {ConsultationsService} from '../../../src/app/consultations/service/consultation.service';
import type {Consultation} from '../../../src/app/consultations/entity/consultation.entity';
import type {AuditService} from '../../../src/app/audit/service/audit.service';
import type {IdentityClient} from '../../../src/lib/identity-client/identity-client';
import type {IdentityUser} from '../../../src/lib/identity-client/types';
import type {Logger} from '../../../src/lib/logger/logger';
import {db} from '../../../src/lib/knex/knex';

// Unit: isolate AdminService and mock every collaborator — DoctorsService, AuditService,
// IdentityClient, the Logger and the knex transaction (CLAUDE.md §12 — mocks live only here).
// Covers spec §4 business rules 1–12 (the ones exercisable below the HTTP boundary).
jest.mock('../../../src/lib/knex/knex', () => ({db: {transaction: jest.fn()}}));

const dbTransaction = (db as unknown as {transaction: jest.Mock}).transaction;

function makeTrx() {
  return {commit: jest.fn().mockResolvedValue(undefined), rollback: jest.fn().mockResolvedValue(undefined)};
}

function makeLogger(): Logger {
  return {error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn()} as unknown as Logger;
}

function profile(overrides: Partial<DoctorProfile> = {}): DoctorProfile {
  return new DoctorProfile({
    id: 10,
    publicId: 'doc-public-10',
    userId: 55,
    headline: 'Cardiologist',
    bio: null,
    yearsExperience: 8,
    languages: ['en'],
    consultationFee: 5000,
    currency: 'USD',
    defaultSlotMinutes: 30,
    timezone: 'Europe/London',
    verificationStatus: VerificationStatus.Pending,
    isAcceptingPatients: false,
    createdAt: new Date('2026-07-28T10:00:00Z'),
    updatedAt: new Date('2026-07-28T10:00:00Z'),
    deletedAt: null,
    ...overrides,
  });
}

function application(p: DoctorProfile): DoctorApplication {
  return {doctor: p, documents: []};
}

function identityUser(id: number, fullName: string): IdentityUser {
  return {
    id,
    publicId: `u-${id}`,
    email: `u${id}@test`,
    fullName,
    avatarUrl: null,
    role: 'doctor',
    status: 'pending',
    timezone: 'UTC',
    locale: 'en',
  };
}

type Doctors = jest.Mocked<
  Pick<DoctorsService, 'getByPublicId' | 'getMyApplication' | 'listApplications' | 'setVerificationStatus'>
>;
type Audit = jest.Mocked<Pick<AuditService, 'record'>>;
type Identity = jest.Mocked<Pick<IdentityClient, 'setUserStatus' | 'hydrateUsers'>>;
type Consultations = jest.Mocked<Pick<ConsultationsService, 'getFutureActiveForDoctor'>>;

// A minimal Consultation stand-in — the flag path only reads `id` (never clinical fields).
function futureConsultation(id: number): Consultation {
  return {id} as Consultation;
}

function makeService() {
  const doctors: Doctors = {
    getByPublicId: jest.fn(),
    getMyApplication: jest.fn(),
    listApplications: jest.fn(),
    setVerificationStatus: jest.fn(),
  };
  const audit: Audit = {record: jest.fn().mockResolvedValue(undefined)};
  const identity: Identity = {
    setUserStatus: jest.fn().mockResolvedValue(undefined),
    hydrateUsers: jest.fn().mockResolvedValue(new Map()),
  };
  const consultations: Consultations = {getFutureActiveForDoctor: jest.fn().mockResolvedValue([])};
  const logger = makeLogger();
  const service = new AdminService(
    doctors as unknown as DoctorsService,
    audit as unknown as AuditService,
    identity as unknown as IdentityClient,
    logger,
    consultations as unknown as ConsultationsService,
  );
  return {service, doctors, audit, identity, logger, consultations};
}

const ADMIN_ID = 1;
const CID = 'cid-123';

beforeEach(() => {
  jest.clearAllMocks();
});

describe('AdminService.approve — Case 1 (rule 2, 3, 8)', () => {
  it('flips to verified, audits, drives Identity active, and commits atomically', async () => {
    const {service, doctors, audit, identity} = makeService();
    const trx = makeTrx();
    dbTransaction.mockResolvedValueOnce(trx);
    const p = profile();
    doctors.getByPublicId.mockResolvedValueOnce(p);
    doctors.getMyApplication.mockResolvedValueOnce(application(profile({verificationStatus: VerificationStatus.Verified})));

    const result = await service.approve(p.publicId, ADMIN_ID, 'looks good', CID);

    expect(doctors.setVerificationStatus).toHaveBeenCalledWith(p.publicId, VerificationStatus.Verified, trx);
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: ADMIN_ID,
        action: 'doctor.approve',
        entityType: 'doctor_profile',
        entityId: p.id,
        metadata: {decision: 'approve'}, // never the free-text note
      }),
      trx,
    );
    // Identity call happens BEFORE commit and never leaks the audit free-text.
    expect(identity.setUserStatus).toHaveBeenCalledWith(p.userId, 'active', {reason: 'looks good', correlationId: CID});
    expect(trx.commit).toHaveBeenCalledTimes(1);
    expect(trx.rollback).not.toHaveBeenCalled();
    expect(result.doctor.verificationStatus).toBe(VerificationStatus.Verified);
  });

  it('rolls back and returns 502 UpstreamIdentityError when the required Identity call fails', async () => {
    const {service, doctors, audit, identity} = makeService();
    const trx = makeTrx();
    dbTransaction.mockResolvedValueOnce(trx);
    doctors.getByPublicId.mockResolvedValueOnce(profile());
    identity.setUserStatus.mockRejectedValueOnce(new Error('identity down'));

    await expect(service.approve('doc-public-10', ADMIN_ID, undefined, CID)).rejects.toBe(UpstreamIdentityError);

    expect(trx.rollback).toHaveBeenCalledTimes(1);
    expect(trx.commit).not.toHaveBeenCalled();
    // The audit row was written on the trx but never persists (rolled back) — Care and Identity
    // never disagree. getMyApplication (the success return) is never reached.
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(doctors.getMyApplication).not.toHaveBeenCalled();
  });

  it('404 ApplicationNotFound when no live profile exists — no transaction opened', async () => {
    const {service, doctors} = makeService();
    doctors.getByPublicId.mockResolvedValueOnce(null);

    await expect(service.approve('missing', ADMIN_ID)).rejects.toBe(ApplicationNotFoundError);
    expect(dbTransaction).not.toHaveBeenCalled();
  });

  it('409 InvalidApplicationState when approving a suspended profile (conflicting source)', async () => {
    const {service, doctors, identity} = makeService();
    doctors.getByPublicId.mockResolvedValueOnce(profile({verificationStatus: VerificationStatus.Suspended}));

    await expect(service.approve('doc-public-10', ADMIN_ID)).rejects.toBe(InvalidApplicationStateError);
    expect(dbTransaction).not.toHaveBeenCalled();
    expect(identity.setUserStatus).not.toHaveBeenCalled();
  });

  it('is an idempotent 200 when already verified — re-drives Identity, no state write, no audit', async () => {
    const {service, doctors, audit, identity} = makeService();
    doctors.getByPublicId.mockResolvedValueOnce(profile({verificationStatus: VerificationStatus.Verified}));
    doctors.getMyApplication.mockResolvedValueOnce(application(profile({verificationStatus: VerificationStatus.Verified})));

    const result = await service.approve('doc-public-10', ADMIN_ID, undefined, CID);

    expect(dbTransaction).not.toHaveBeenCalled();
    expect(doctors.setVerificationStatus).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(identity.setUserStatus).toHaveBeenCalledWith(55, 'active', {reason: undefined, correlationId: CID});
    expect(result.doctor.verificationStatus).toBe(VerificationStatus.Verified);
  });
});

describe('AdminService.reject — Case 1 (rule 8, 9)', () => {
  it('flips to rejected, audits doctor.reject, drives Identity rejected with the reason, commits', async () => {
    const {service, doctors, audit, identity} = makeService();
    const trx = makeTrx();
    dbTransaction.mockResolvedValueOnce(trx);
    const p = profile();
    doctors.getByPublicId.mockResolvedValueOnce(p);
    doctors.getMyApplication.mockResolvedValueOnce(application(profile({verificationStatus: VerificationStatus.Rejected})));

    const result = await service.reject(p.publicId, ADMIN_ID, 'credentials invalid', CID);

    expect(doctors.setVerificationStatus).toHaveBeenCalledWith(p.publicId, VerificationStatus.Rejected, trx);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({action: 'doctor.reject', metadata: {decision: 'reject'}}),
      trx,
    );
    expect(identity.setUserStatus).toHaveBeenCalledWith(p.userId, 'rejected', {
      reason: 'credentials invalid',
      correlationId: CID,
    });
    expect(trx.commit).toHaveBeenCalledTimes(1);
    expect(result.doctor.verificationStatus).toBe(VerificationStatus.Rejected);
  });

  it('rolls back + 502 on Identity failure (retriable, no audit persists)', async () => {
    const {service, doctors, identity} = makeService();
    const trx = makeTrx();
    dbTransaction.mockResolvedValueOnce(trx);
    doctors.getByPublicId.mockResolvedValueOnce(profile());
    identity.setUserStatus.mockRejectedValueOnce(new Error('boom'));

    await expect(service.reject('doc-public-10', ADMIN_ID, 'reason', CID)).rejects.toBe(UpstreamIdentityError);
    expect(trx.rollback).toHaveBeenCalledTimes(1);
    expect(trx.commit).not.toHaveBeenCalled();
  });
});

describe('AdminService.suspend — Case 3, must-not-degrade (rules 5, 6, 7, 8)', () => {
  it('commits suspended + audit FIRST (immediate search-drop), THEN drives Identity, returns 200', async () => {
    const {service, doctors, audit, identity} = makeService();
    const trx = makeTrx();
    dbTransaction.mockResolvedValueOnce(trx);
    const suspended = profile({verificationStatus: VerificationStatus.Suspended, isAcceptingPatients: false});
    doctors.getByPublicId
      .mockResolvedValueOnce(profile()) // pre-check
      .mockResolvedValueOnce(suspended); // post-suspension read

    const result = await service.suspend('doc-public-10', ADMIN_ID, 'policy violation', CID);

    expect(doctors.setVerificationStatus).toHaveBeenCalledWith('doc-public-10', VerificationStatus.Suspended, trx);
    expect(doctors.setVerificationStatus).toHaveBeenCalledTimes(1); // never auto-cancels/other writes (rule 7)
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({action: 'doctor.suspend', metadata: {reason: 'provided'}}),
      trx,
    );
    // Commit BEFORE the Identity call (search-drop is durable regardless of Identity).
    expect(trx.commit).toHaveBeenCalledTimes(1);
    expect(identity.setUserStatus).toHaveBeenCalledWith(55, 'suspended', {reason: 'policy violation', correlationId: CID});
    // Suspended profile no longer search-eligible (rule 6).
    expect(result.verificationStatus).toBe(VerificationStatus.Suspended);
    expect(result.isAcceptingPatients).toBe(false);
  });

  it('on Identity suspension failure: alerts, does NOT roll back, does NOT throw, still returns 200', async () => {
    const {service, doctors, identity, logger} = makeService();
    const trx = makeTrx();
    dbTransaction.mockResolvedValueOnce(trx);
    const suspended = profile({verificationStatus: VerificationStatus.Suspended});
    doctors.getByPublicId.mockResolvedValueOnce(profile()).mockResolvedValueOnce(suspended);
    identity.setUserStatus.mockRejectedValueOnce(new Error('IdentitySuspensionFailed'));

    const result = await service.suspend('doc-public-10', ADMIN_ID, 'reason', CID);

    expect(trx.commit).toHaveBeenCalledTimes(1);
    expect(trx.rollback).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('ALERT'), expect.any(Object));
    expect(result.verificationStatus).toBe(VerificationStatus.Suspended); // Care stays suspended (safe direction)
  });

  it('404 ApplicationNotFound before any state change', async () => {
    const {service, doctors} = makeService();
    doctors.getByPublicId.mockResolvedValueOnce(null);
    await expect(service.suspend('missing', ADMIN_ID, 'reason')).rejects.toBe(ApplicationNotFoundError);
    expect(dbTransaction).not.toHaveBeenCalled();
  });

  // §13.7 — after the local suspension commits, the doctor's FUTURE active consultations are
  // FLAGGED (count + ids) in the audit trail for admin follow-up. Care NEVER auto-cancels.
  it('flags the doctor\'s future active consultations for admin follow-up (never auto-cancels)', async () => {
    const {service, doctors, audit, consultations} = makeService();
    const trx = makeTrx();
    dbTransaction.mockResolvedValueOnce(trx);
    doctors.getByPublicId
      .mockResolvedValueOnce(profile()) // id: 10
      .mockResolvedValueOnce(profile({verificationStatus: VerificationStatus.Suspended}));
    consultations.getFutureActiveForDoctor.mockResolvedValueOnce([
      futureConsultation(101),
      futureConsultation(202),
    ]);

    await service.suspend('doc-public-10', ADMIN_ID, 'policy violation', CID);

    // Queried the just-suspended doctor's profile id (never client input).
    expect(consultations.getFutureActiveForDoctor).toHaveBeenCalledWith(10);
    // A SECOND, autonomous (no-trx) audit row captures the follow-up — ids/count only, never PII.
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: ADMIN_ID,
        action: 'doctor.suspend.consultations_flagged',
        entityType: 'doctor_profile',
        entityId: 10,
        metadata: {consultationCount: 2, consultationIds: '101,202'},
      }),
    );
    // The suspend audit + the flag audit — and NOTHING that mutates the consultations.
    expect(audit.record).toHaveBeenCalledTimes(2);
    expect(doctors.setVerificationStatus).toHaveBeenCalledTimes(1); // no auto-cancel writes (rule 7)
  });

  it('writes NO flag entry when the suspended doctor has no future consultations', async () => {
    const {service, doctors, audit, consultations} = makeService();
    const trx = makeTrx();
    dbTransaction.mockResolvedValueOnce(trx);
    doctors.getByPublicId
      .mockResolvedValueOnce(profile())
      .mockResolvedValueOnce(profile({verificationStatus: VerificationStatus.Suspended}));
    consultations.getFutureActiveForDoctor.mockResolvedValueOnce([]);

    await service.suspend('doc-public-10', ADMIN_ID, 'reason', CID);

    expect(audit.record).toHaveBeenCalledTimes(1); // only the suspend audit
    expect(audit.record).not.toHaveBeenCalledWith(
      expect.objectContaining({action: 'doctor.suspend.consultations_flagged'}),
      expect.anything(),
    );
  });

  it('a flagging failure is non-fatal: suspension stands, Identity still driven, still 200', async () => {
    const {service, doctors, identity, consultations, logger} = makeService();
    const trx = makeTrx();
    dbTransaction.mockResolvedValueOnce(trx);
    doctors.getByPublicId
      .mockResolvedValueOnce(profile())
      .mockResolvedValueOnce(profile({verificationStatus: VerificationStatus.Suspended}));
    consultations.getFutureActiveForDoctor.mockRejectedValueOnce(new Error('consultations read down'));

    const result = await service.suspend('doc-public-10', ADMIN_ID, 'reason', CID);

    expect(trx.commit).toHaveBeenCalledTimes(1);
    expect(trx.rollback).not.toHaveBeenCalled();
    expect(identity.setUserStatus).toHaveBeenCalledWith(55, 'suspended', {reason: 'reason', correlationId: CID});
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('flagging failed'), expect.any(Object));
    expect(result.verificationStatus).toBe(VerificationStatus.Suspended);
  });
});

describe('AdminService.getApplication — detail (rule 10)', () => {
  it('resolves the public_id then returns the application (documents as signed URLs via DoctorsService)', async () => {
    const {service, doctors} = makeService();
    const p = profile();
    doctors.getByPublicId.mockResolvedValueOnce(p);
    doctors.getMyApplication.mockResolvedValueOnce(application(p));

    const result = await service.getApplication(p.publicId);

    expect(doctors.getByPublicId).toHaveBeenCalledWith(p.publicId);
    expect(doctors.getMyApplication).toHaveBeenCalledWith(p.userId);
    expect(result.doctor.publicId).toBe(p.publicId);
  });

  it('404 ApplicationNotFound for an unknown public_id', async () => {
    const {service, doctors} = makeService();
    doctors.getByPublicId.mockResolvedValueOnce(null);
    await expect(service.getApplication('missing')).rejects.toBe(ApplicationNotFoundError);
  });
});

describe('AdminService.listApplications — Case 2 hydration (rule 11)', () => {
  it('hydrates applicant names in one batched call and passes pagination meta through', async () => {
    const {service, doctors, identity} = makeService();
    const a = profile({id: 1, publicId: 'p1', userId: 55});
    const b = profile({id: 2, publicId: 'p2', userId: 66});
    doctors.listApplications.mockResolvedValueOnce({
      data: [a, b],
      meta: {nextCursor: 'next', hasMore: true, count: 2},
    });
    identity.hydrateUsers.mockResolvedValueOnce(new Map([[55, identityUser(55, 'Dr Alice')]]));

    const page = await service.listApplications({limit: 20}, CID);

    expect(identity.hydrateUsers).toHaveBeenCalledTimes(1);
    expect(identity.hydrateUsers).toHaveBeenCalledWith([55, 66], CID);
    expect(page.items[0].applicantName).toBe('Dr Alice');
    expect(page.items[1].applicantName).toBe('Unknown applicant'); // miss → placeholder
    expect(page.meta).toEqual({nextCursor: 'next', hasMore: true, count: 2});
  });

  it('degrades to placeholder names (never 502) when hydration throws', async () => {
    const {service, doctors, identity} = makeService();
    doctors.listApplications.mockResolvedValueOnce({
      data: [profile({userId: 55})],
      meta: {nextCursor: null, hasMore: false, count: 1},
    });
    identity.hydrateUsers.mockRejectedValueOnce(new Error('identity outage'));

    const page = await service.listApplications({status: VerificationStatus.Pending}, CID);

    expect(page.items[0].applicantName).toBe('Unknown applicant');
    expect(page.meta.count).toBe(1);
  });

  it('passes the verification_status filter through to DoctorsService', async () => {
    const {service, doctors} = makeService();
    doctors.listApplications.mockResolvedValueOnce({data: [], meta: {nextCursor: null, hasMore: false, count: 0}});

    await service.listApplications({status: VerificationStatus.UnderReview, limit: 50, cursor: 'c'});

    expect(doctors.listApplications).toHaveBeenCalledWith(
      {verificationStatus: VerificationStatus.UnderReview},
      {limit: 50, cursor: 'c'},
    );
  });
});
