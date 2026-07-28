import {DoctorsService} from '../../../src/app/doctors/service/doctors.service';
import {DoctorProfile} from '../../../src/app/doctors/entity/doctor-profile.entity';
import {VerificationDocument} from '../../../src/app/doctors/entity/verification-document.entity';
import {DocumentType, VerificationStatus} from '../../../src/app/doctors/enums';
import {
  DoctorProfileExistsError,
  DoctorProfileNotFoundError,
  InvalidFileTypeError,
  InvalidStorageKeyError,
  InvalidTimezoneError,
} from '../../../src/app/doctors/errors';
import type {DoctorApplyDto} from '../../../src/app/doctors/dto/doctor-apply.dto';
import * as profileRepo from '../../../src/app/doctors/repository/doctor-profile.repository';
import * as documentRepo from '../../../src/app/doctors/repository/verification-document.repository';
import {db} from '../../../src/lib/knex/knex';
import type {Logger} from '../../../src/lib/logger/logger';
import type {StoragePresigner} from '../../../src/lib/storage/storage.presigner';

// Unit: isolate DoctorsService, mock its repositories, the storage presigner, and the knex
// transaction (CLAUDE.md §12 — mocks live only here). Covers the spec §4 business rules.
jest.mock('../../../src/app/doctors/repository/doctor-profile.repository');
jest.mock('../../../src/app/doctors/repository/verification-document.repository');
jest.mock('../../../src/lib/knex/knex', () => ({db: {transaction: jest.fn()}}));

const findByUserId = profileRepo.findByUserId as jest.MockedFunction<typeof profileRepo.findByUserId>;
const findByPublicId = profileRepo.findByPublicId as jest.MockedFunction<typeof profileRepo.findByPublicId>;
const findById = profileRepo.findById as jest.MockedFunction<typeof profileRepo.findById>;
const insertDoctorProfile = profileRepo.insertDoctorProfile as jest.MockedFunction<typeof profileRepo.insertDoctorProfile>;
const updateDoctorProfile = profileRepo.updateDoctorProfile as jest.MockedFunction<typeof profileRepo.updateDoctorProfile>;
const updateVerificationStatus = profileRepo.updateVerificationStatus as jest.MockedFunction<typeof profileRepo.updateVerificationStatus>;
const listDoctorProfiles = profileRepo.listDoctorProfiles as jest.MockedFunction<typeof profileRepo.listDoctorProfiles>;
const insertVerificationDocument = documentRepo.insertVerificationDocument as jest.MockedFunction<typeof documentRepo.insertVerificationDocument>;
const findByDoctorId = documentRepo.findByDoctorId as jest.MockedFunction<typeof documentRepo.findByDoctorId>;

const dbTransaction = (db as unknown as {transaction: jest.Mock}).transaction;

function makeTrx() {
  return {commit: jest.fn().mockResolvedValue(undefined), rollback: jest.fn().mockResolvedValue(undefined)};
}

function makePresigner(): jest.Mocked<StoragePresigner> {
  return {
    buildKey: jest.fn((prefix: string, owner: string, ext: string) => `${prefix}/${owner}/generated-uuid.${ext}`),
    presignUpload: jest.fn(async ({key}) => ({uploadUrl: `https://upload/${key}`, key})),
    presignDownload: jest.fn(async ({key}) => `https://signed/${key}`),
  };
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

const applyDto: DoctorApplyDto = {
  headline: 'Cardiologist',
  bio: null,
  yearsExperience: 8,
  languages: ['en'],
  consultationFee: 5000,
  currency: 'usd', // lowercase on purpose — normalization (rule 8)
  defaultSlotMinutes: 30,
  timezone: 'Europe/London',
};

let presigner: jest.Mocked<StoragePresigner>;
let logger: Logger;
let service: DoctorsService;

beforeEach(() => {
  jest.clearAllMocks();
  presigner = makePresigner();
  logger = makeLogger();
  service = new DoctorsService(presigner, logger);
});

describe('DoctorsService.apply', () => {
  it('rule 2: creates a pending, non-accepting profile with normalized currency + validated tz', async () => {
    findByUserId.mockResolvedValue(null);
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    insertDoctorProfile.mockResolvedValue(profile());

    await service.apply(55, applyDto);

    const [input, conn] = insertDoctorProfile.mock.calls[0];
    expect(input).toMatchObject({
      userId: 55,
      verificationStatus: VerificationStatus.Pending,
      isAcceptingPatients: false,
      currency: 'USD', // uppercased
      timezone: 'Europe/London',
    });
    expect(conn).toBe(trx); // written inside the transaction (rule 9)
    expect(trx.commit).toHaveBeenCalledTimes(1);
    expect(trx.rollback).not.toHaveBeenCalled();
  });

  it('rule 1: advisory 409 when the caller already owns a profile (no transaction opened)', async () => {
    findByUserId.mockResolvedValue(profile());
    await expect(service.apply(55, applyDto)).rejects.toBe(DoctorProfileExistsError);
    expect(dbTransaction).not.toHaveBeenCalled();
    expect(insertDoctorProfile).not.toHaveBeenCalled();
  });

  it('rule 1: maps a concurrent unique-violation (pg 23505) to 409 and rolls back — never a 500', async () => {
    findByUserId.mockResolvedValue(null);
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    insertDoctorProfile.mockRejectedValue({code: '23505'});

    await expect(service.apply(55, applyDto)).rejects.toBe(DoctorProfileExistsError);
    expect(trx.rollback).toHaveBeenCalledTimes(1);
    expect(trx.commit).not.toHaveBeenCalled();
  });

  it('rule 9: all-or-nothing — an insert failure rolls back and propagates', async () => {
    findByUserId.mockResolvedValue(null);
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    const boom = new Error('db down');
    insertDoctorProfile.mockRejectedValue(boom);

    await expect(service.apply(55, applyDto)).rejects.toBe(boom);
    expect(trx.rollback).toHaveBeenCalledTimes(1);
    expect(trx.commit).not.toHaveBeenCalled();
  });

  it('rule 8: rejects an invalid IANA timezone before touching the DB', async () => {
    findByUserId.mockResolvedValue(null);
    await expect(service.apply(55, {...applyDto, timezone: 'Mars/Phobos'})).rejects.toBe(InvalidTimezoneError);
    expect(dbTransaction).not.toHaveBeenCalled();
  });
});

describe('DoctorsService ownership (rule 3)', () => {
  it('getMyProfile returns the caller profile', async () => {
    findByUserId.mockResolvedValue(profile());
    await expect(service.getMyProfile(55)).resolves.toMatchObject({id: 10});
  });

  it.each([
    ['getMyProfile', () => service.getMyProfile(55)],
    ['updateMyProfile', () => service.updateMyProfile(55, {headline: 'x'})],
    ['createUploadUrl', () => service.createUploadUrl(55, {fileType: 'application/pdf'})],
    ['recordDocument', () => service.recordDocument(55, {type: DocumentType.License, fileUrl: 'k'})],
    ['getMyApplication', () => service.getMyApplication(55)],
  ])('%s → 404 DoctorProfileNotFound when the caller owns no profile', async (_name, call) => {
    findByUserId.mockResolvedValue(null);
    await expect(call()).rejects.toBe(DoctorProfileNotFoundError);
  });
});

describe('DoctorsService.updateMyProfile', () => {
  it('rule 4: toggles isAcceptingPatients independent of verification_status', async () => {
    findByUserId.mockResolvedValue(profile());
    updateDoctorProfile.mockResolvedValue(profile({isAcceptingPatients: true}));

    await service.updateMyProfile(55, {isAcceptingPatients: true});

    const [id, patch] = updateDoctorProfile.mock.calls[0];
    expect(id).toBe(10);
    expect(patch).toEqual({isAcceptingPatients: true});
  });

  it('rule 5: builds a patch that never contains verificationStatus/userId/publicId', async () => {
    findByUserId.mockResolvedValue(profile());
    updateDoctorProfile.mockResolvedValue(profile());

    await service.updateMyProfile(55, {headline: 'New', currency: 'eur'});

    const [, patch] = updateDoctorProfile.mock.calls[0];
    expect(patch).toEqual({headline: 'New', currency: 'EUR'}); // currency normalized (rule 8)
    expect(patch).not.toHaveProperty('verificationStatus');
    expect(patch).not.toHaveProperty('userId');
    expect(patch).not.toHaveProperty('publicId');
  });

  it('rejects an empty patch with 400 ValidationError', async () => {
    findByUserId.mockResolvedValue(profile());
    await expect(service.updateMyProfile(55, {})).rejects.toMatchObject({code: 'ValidationError', statusCode: 400});
    expect(updateDoctorProfile).not.toHaveBeenCalled();
  });

  it('rule 8: rejects an invalid timezone on update', async () => {
    findByUserId.mockResolvedValue(profile());
    await expect(service.updateMyProfile(55, {timezone: 'Nope/Nowhere'})).rejects.toBe(InvalidTimezoneError);
  });
});

describe('DoctorsService.createUploadUrl', () => {
  it('builds a caller-namespaced key and mints a presigned PUT for an allowed MIME type', async () => {
    findByUserId.mockResolvedValue(profile());

    const res = await service.createUploadUrl(55, {fileType: 'image/png'});

    expect(presigner.buildKey).toHaveBeenCalledWith('verification-documents', 'doc-public-10', 'png');
    expect(presigner.presignUpload).toHaveBeenCalledWith({
      key: 'verification-documents/doc-public-10/generated-uuid.png',
      contentType: 'image/png',
    });
    expect(res.key).toBe('verification-documents/doc-public-10/generated-uuid.png');
  });

  it('rejects a MIME type outside the allow-list with 400 InvalidFileType', async () => {
    findByUserId.mockResolvedValue(profile());
    await expect(service.createUploadUrl(55, {fileType: 'application/zip'})).rejects.toBe(InvalidFileTypeError);
    expect(presigner.presignUpload).not.toHaveBeenCalled();
  });
});

describe('DoctorsService.recordDocument', () => {
  const key = 'verification-documents/doc-public-10/generated-uuid.pdf';

  function doc(): VerificationDocument {
    return new VerificationDocument({
      id: 1,
      publicId: 'vd-public-1',
      doctorId: 10,
      type: DocumentType.License,
      fileUrl: key,
      status: 'pending',
      reviewedBy: null,
      reviewNote: null,
      createdAt: new Date('2026-07-28T11:00:00Z'),
      updatedAt: new Date('2026-07-28T11:00:00Z'),
      deletedAt: null,
    });
  }

  it('rule 6: records the KEY as pending and returns a freshly-minted signed GET url', async () => {
    findByUserId.mockResolvedValue(profile());
    insertVerificationDocument.mockResolvedValue(doc());

    const {document, signedUrl} = await service.recordDocument(55, {type: DocumentType.License, fileUrl: key});

    expect(insertVerificationDocument).toHaveBeenCalledWith({
      doctorId: 10,
      type: DocumentType.License,
      fileUrl: key,
      status: 'pending',
    });
    expect(presigner.presignDownload).toHaveBeenCalledWith({key});
    expect(document.fileUrl).toBe(key);
    expect(signedUrl).toBe(`https://signed/${key}`);
  });

  it('rule 6: never logs the object key or the signed url', async () => {
    findByUserId.mockResolvedValue(profile());
    insertVerificationDocument.mockResolvedValue(doc());

    await service.recordDocument(55, {type: DocumentType.License, fileUrl: key});

    for (const method of [logger.info, logger.warn, logger.error, logger.debug] as jest.Mock[]) {
      for (const call of method.mock.calls) {
        expect(JSON.stringify(call)).not.toContain(key);
      }
    }
  });

  it('rule 7: rejects a key outside the caller namespace with 400 InvalidStorageKey', async () => {
    findByUserId.mockResolvedValue(profile());
    await expect(
      service.recordDocument(55, {
        type: DocumentType.License,
        fileUrl: 'verification-documents/some-other-doctor/x.pdf',
      }),
    ).rejects.toBe(InvalidStorageKeyError);
    expect(insertVerificationDocument).not.toHaveBeenCalled();
  });
});

describe('DoctorsService.getMyApplication', () => {
  it('returns the profile plus every document with a per-request signed url (no N+1)', async () => {
    findByUserId.mockResolvedValue(profile());
    const docs = [
      new VerificationDocument({id: 1, publicId: 'a', doctorId: 10, type: 'license', fileUrl: 'k1', status: 'pending', reviewedBy: null, reviewNote: null, createdAt: new Date(), updatedAt: new Date(), deletedAt: null}),
      new VerificationDocument({id: 2, publicId: 'b', doctorId: 10, type: 'id', fileUrl: 'k2', status: 'pending', reviewedBy: null, reviewNote: null, createdAt: new Date(), updatedAt: new Date(), deletedAt: null}),
    ];
    findByDoctorId.mockResolvedValue(docs);

    const app = await service.getMyApplication(55);

    expect(findByDoctorId).toHaveBeenCalledTimes(1); // single index-backed query
    expect(app.documents).toHaveLength(2);
    expect(app.documents[0].signedUrl).toBe('https://signed/k1');
    expect(app.documents[1].signedUrl).toBe('https://signed/k2');
  });
});

describe('DoctorsService consumer surface (admin US2 / discovery US3)', () => {
  it('getProfileByUserId delegates to the repo (nullable)', async () => {
    findByUserId.mockResolvedValue(null);
    await expect(service.getProfileByUserId(99)).resolves.toBeNull();
  });

  it('getByPublicId delegates to the repo (nullable)', async () => {
    findByPublicId.mockResolvedValue(profile());
    await expect(service.getByPublicId('doc-public-10')).resolves.toMatchObject({id: 10});
  });

  it('setVerificationStatus resolves a public_id then updates', async () => {
    findByPublicId.mockResolvedValue(profile());
    updateVerificationStatus.mockResolvedValue(profile({verificationStatus: VerificationStatus.Verified}));

    const res = await service.setVerificationStatus('doc-public-10', VerificationStatus.Verified);

    expect(findByPublicId).toHaveBeenCalledWith('doc-public-10', db);
    expect(updateVerificationStatus).toHaveBeenCalledWith(10, VerificationStatus.Verified, db);
    expect(res.verificationStatus).toBe(VerificationStatus.Verified);
  });

  it('setVerificationStatus resolves a numeric id then updates', async () => {
    findById.mockResolvedValue(profile());
    updateVerificationStatus.mockResolvedValue(profile({verificationStatus: VerificationStatus.Suspended}));

    await service.setVerificationStatus(10, VerificationStatus.Suspended);

    expect(findById).toHaveBeenCalledWith(10, db);
    expect(updateVerificationStatus).toHaveBeenCalledWith(10, VerificationStatus.Suspended, db);
  });

  it('setVerificationStatus → 404 when the target is unknown', async () => {
    findByPublicId.mockResolvedValue(null);
    await expect(service.setVerificationStatus('missing', VerificationStatus.Verified)).rejects.toBe(
      DoctorProfileNotFoundError,
    );
    expect(updateVerificationStatus).not.toHaveBeenCalled();
  });

  it('listApplications forwards filter + page to the repo', async () => {
    listDoctorProfiles.mockResolvedValue({data: [], meta: {nextCursor: null, hasMore: false, count: 0}});
    await service.listApplications({verificationStatus: VerificationStatus.Pending}, {limit: 20});
    expect(listDoctorProfiles).toHaveBeenCalledWith(
      {verificationStatus: VerificationStatus.Pending},
      {limit: 20},
      db,
    );
  });
});
