import {RecordsService} from '../../../src/app/records/service/records.service';
import {MedicalRecord} from '../../../src/app/records/entity/medical-record.entity';
import {MedicalRecordAmendment} from '../../../src/app/records/entity/medical-record-amendment.entity';
import {RecordAttachment} from '../../../src/app/records/entity/record-attachment.entity';
import {Consultation} from '../../../src/app/consultations/entity/consultation.entity';
import {ConsultationStatus} from '../../../src/app/consultations/enums';
import {DoctorProfile} from '../../../src/app/doctors/entity/doctor-profile.entity';
import {AuditAction, AuditEntityType} from '../../../src/app/audit/enums';
import {AuditWriteFailedError} from '../../../src/app/audit/errors';
import {
  AmendmentReasonRequiredError,
  ConsultationNotCompletedError,
  ConsultationNotFoundError,
  InvalidFileTypeError,
  InvalidStorageKeyError,
  MedicalRecordExistsError,
  MedicalRecordNotFoundError,
  RecordAttachmentNotFoundError,
} from '../../../src/app/records/errors';
import type {ConsultationsService} from '../../../src/app/consultations/service/consultation.service';
import type {DoctorsService} from '../../../src/app/doctors/service/doctors.service';
import type {AuditService} from '../../../src/app/audit/service/audit.service';
import type {StoragePresigner} from '../../../src/lib/storage/storage.presigner';
import * as recordRepo from '../../../src/app/records/repository/medical-record.repository';
import * as amendmentRepo from '../../../src/app/records/repository/medical-record-amendment.repository';
import * as attachmentRepo from '../../../src/app/records/repository/record-attachment.repository';
import {db} from '../../../src/lib/knex/knex';
import {addTime} from '../../../src/pkg/utils/time';

// Unit: isolate RecordsService; mock the three repositories, the consultations/doctors seams, the
// AuditService, the storage presigner, and the knex transaction (CLAUDE.md §12 — mocks live only
// here). Covers every §4 clinical business rule: completed-only create, assigned-doctor-only writes,
// 24h edit-vs-amend, patients read-only, admins/cross-owner → 404, blocking+failing audit, signed
// attachments.
jest.mock('../../../src/app/records/repository/medical-record.repository');
jest.mock('../../../src/app/records/repository/medical-record-amendment.repository');
jest.mock('../../../src/app/records/repository/record-attachment.repository');
jest.mock('../../../src/lib/knex/knex', () => ({db: {transaction: jest.fn()}}));

const findByConsultationId = recordRepo.findByConsultationId as jest.MockedFunction<typeof recordRepo.findByConsultationId>;
const insertRecord = recordRepo.insertRecord as jest.MockedFunction<typeof recordRepo.insertRecord>;
const findByPublicIdForReader = recordRepo.findByPublicIdForReader as jest.MockedFunction<typeof recordRepo.findByPublicIdForReader>;
const findByPublicIdForWriter = recordRepo.findByPublicIdForWriter as jest.MockedFunction<typeof recordRepo.findByPublicIdForWriter>;
const lockByPublicIdForWriter = recordRepo.lockByPublicIdForWriter as jest.MockedFunction<typeof recordRepo.lockByPublicIdForWriter>;
const updateInPlace = recordRepo.updateInPlace as jest.MockedFunction<typeof recordRepo.updateInPlace>;
const markAmended = recordRepo.markAmended as jest.MockedFunction<typeof recordRepo.markAmended>;
const listByPatientId = recordRepo.listByPatientId as jest.MockedFunction<typeof recordRepo.listByPatientId>;
const insertAmendment = amendmentRepo.insertAmendment as jest.MockedFunction<typeof amendmentRepo.insertAmendment>;
const listAmendmentsByRecordId = amendmentRepo.listByRecordId as jest.MockedFunction<typeof amendmentRepo.listByRecordId>;
const insertAttachment = attachmentRepo.insertAttachment as jest.MockedFunction<typeof attachmentRepo.insertAttachment>;
const listAttachmentsByRecordId = attachmentRepo.listByRecordId as jest.MockedFunction<typeof attachmentRepo.listByRecordId>;
const findAttachmentForRecord = attachmentRepo.findByPublicIdForRecord as jest.MockedFunction<typeof attachmentRepo.findByPublicIdForRecord>;
const softDeleteAttachment = attachmentRepo.softDeleteById as jest.MockedFunction<typeof attachmentRepo.softDeleteById>;
const dbTransaction = (db as unknown as {transaction: jest.Mock}).transaction;

const DOCTOR_USER_ID = 500;
const PATIENT_USER_ID = 900;
const DOCTOR_PROFILE_ID = 10;
const PATIENT_PROFILE_ID = 20;
const CONSULTATION_ID = 1;
const RECORD_ID = 77;

const doctorCaller = {userId: DOCTOR_USER_ID, role: 'doctor', status: 'active'};
const patientCaller = {userId: PATIENT_USER_ID, role: 'patient', status: 'active'};
const adminCaller = {userId: 7, role: 'admin', status: 'active'};

function makeTrx() {
  return {commit: jest.fn().mockResolvedValue(undefined), rollback: jest.fn().mockResolvedValue(undefined)};
}

function completedConsultation(overrides: Partial<Consultation> = {}): Consultation {
  return new Consultation({
    id: CONSULTATION_ID,
    publicId: 'cons-pub',
    doctorId: DOCTOR_PROFILE_ID,
    patientId: PATIENT_PROFILE_ID,
    status: ConsultationStatus.Completed,
    doctorPublicId: 'doc-pub',
    patientPublicId: 'pat-pub',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
}

function record(overrides: Partial<MedicalRecord> = {}): MedicalRecord {
  return new MedicalRecord({
    id: RECORD_ID,
    publicId: 'rec-pub',
    consultationId: CONSULTATION_ID,
    patientId: PATIENT_PROFILE_ID,
    doctorId: DOCTOR_PROFILE_ID,
    chiefComplaint: 'cough',
    examinationNotes: null,
    diagnosisText: null,
    diagnosisCode: null,
    treatmentPlan: null,
    followUpInDays: null,
    isAmended: false,
    createdAt: new Date(), // < 24h old by default (edit path)
    updatedAt: new Date(),
    deletedAt: null,
    consultationPublicId: 'cons-pub',
    patientPublicId: 'pat-pub',
    doctorPublicId: 'doc-pub',
    ...overrides,
  });
}

function attachment(overrides: Partial<RecordAttachment> = {}): RecordAttachment {
  return new RecordAttachment({
    id: 301,
    publicId: 'att-pub',
    recordId: RECORD_ID,
    fileUrl: 'record-attachments/rec-pub/abc.pdf',
    fileType: 'application/pdf',
    description: null,
    createdAt: new Date(),
    deletedAt: null,
    ...overrides,
  });
}

let consultations: jest.Mocked<ConsultationsService>;
let doctors: jest.Mocked<DoctorsService>;
let audit: jest.Mocked<AuditService>;
let presigner: jest.Mocked<StoragePresigner>;
let service: RecordsService;

beforeEach(() => {
  jest.clearAllMocks();
  dbTransaction.mockResolvedValue(makeTrx());
  consultations = {getForRecordAccess: jest.fn()} as unknown as jest.Mocked<ConsultationsService>;
  doctors = {getProfileByUserId: jest.fn()} as unknown as jest.Mocked<DoctorsService>;
  audit = {record: jest.fn().mockResolvedValue(undefined)} as unknown as jest.Mocked<AuditService>;
  presigner = {
    buildKey: jest.fn(() => 'record-attachments/rec-pub/new.pdf'),
    presignUpload: jest.fn().mockResolvedValue({uploadUrl: 'https://up', key: 'record-attachments/rec-pub/new.pdf'}),
    presignDownload: jest.fn().mockResolvedValue('https://signed-get'),
  } as unknown as jest.Mocked<StoragePresigner>;
  listAttachmentsByRecordId.mockResolvedValue([]);
  service = new RecordsService(consultations, doctors, audit, presigner);
});

// ─────────────────────────────── create ───────────────────────────────
describe('createRecord', () => {
  beforeEach(() => {
    doctors.getProfileByUserId.mockResolvedValue(new DoctorProfile({id: DOCTOR_PROFILE_ID, userId: DOCTOR_USER_ID}));
    findByConsultationId.mockResolvedValue(null);
    insertRecord.mockResolvedValue(record());
  });

  it('creates a record for a completed consultation by the assigned doctor + audits inside the trx', async () => {
    consultations.getForRecordAccess.mockResolvedValue(completedConsultation());
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);

    const view = await service.createRecord(doctorCaller, 'cons-pub', {chiefComplaint: 'cough'});

    expect(view.record.publicId).toBe('rec-pub');
    expect(view.record.consultationPublicId).toBe('cons-pub');
    expect(insertRecord).toHaveBeenCalledWith(
      {consultationId: CONSULTATION_ID, patientId: PATIENT_PROFILE_ID, doctorId: DOCTOR_PROFILE_ID, clinical: {chiefComplaint: 'cough'}},
      trx,
    );
    // audit composed INTO the transaction (write path)
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({actorUserId: DOCTOR_USER_ID, action: AuditAction.RecordCreate, entityType: AuditEntityType.MedicalRecord, entityId: RECORD_ID}),
      trx,
    );
    expect(trx.commit).toHaveBeenCalled();
  });

  it('404 ConsultationNotFound when the consultation is missing', async () => {
    consultations.getForRecordAccess.mockResolvedValue(null);
    await expect(service.createRecord(doctorCaller, 'cons-pub', {})).rejects.toBe(ConsultationNotFoundError);
    expect(insertRecord).not.toHaveBeenCalled();
  });

  it('404 (not 403) when the caller is not the assigned doctor', async () => {
    consultations.getForRecordAccess.mockResolvedValue(completedConsultation({doctorId: 999}));
    await expect(service.createRecord(doctorCaller, 'cons-pub', {})).rejects.toBe(ConsultationNotFoundError);
  });

  it('404 when the caller has no doctor profile at all (patient/admin cannot create)', async () => {
    consultations.getForRecordAccess.mockResolvedValue(completedConsultation());
    doctors.getProfileByUserId.mockResolvedValue(null);
    await expect(service.createRecord(patientCaller, 'cons-pub', {})).rejects.toBe(ConsultationNotFoundError);
  });

  it('409 ConsultationNotCompleted when the consultation is not completed', async () => {
    consultations.getForRecordAccess.mockResolvedValue(completedConsultation({status: ConsultationStatus.InProgress}));
    await expect(service.createRecord(doctorCaller, 'cons-pub', {})).rejects.toBe(ConsultationNotCompletedError);
    expect(insertRecord).not.toHaveBeenCalled();
  });

  it('409 MedicalRecordExists on the advisory duplicate check', async () => {
    consultations.getForRecordAccess.mockResolvedValue(completedConsultation());
    findByConsultationId.mockResolvedValue(record());
    await expect(service.createRecord(doctorCaller, 'cons-pub', {})).rejects.toBe(MedicalRecordExistsError);
  });

  it('maps a unique-violation (concurrent create) to 409 MedicalRecordExists and rolls back', async () => {
    consultations.getForRecordAccess.mockResolvedValue(completedConsultation());
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    insertRecord.mockRejectedValue({code: '23505'});
    await expect(service.createRecord(doctorCaller, 'cons-pub', {})).rejects.toBe(MedicalRecordExistsError);
    expect(trx.rollback).toHaveBeenCalled();
  });

  it('rolls back and fails the create when the audit write fails (audit-failure-fails-access)', async () => {
    consultations.getForRecordAccess.mockResolvedValue(completedConsultation());
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    audit.record.mockRejectedValue(AuditWriteFailedError);
    await expect(service.createRecord(doctorCaller, 'cons-pub', {})).rejects.toBe(AuditWriteFailedError);
    expect(trx.rollback).toHaveBeenCalled();
    expect(trx.commit).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────── read ───────────────────────────────
describe('getRecordForCaller', () => {
  it('returns the clinical view for the record owner and awaits the read audit', async () => {
    findByPublicIdForReader.mockResolvedValue(record());
    listAttachmentsByRecordId.mockResolvedValue([attachment()]);

    const view = await service.getRecordForCaller(patientCaller, 'rec-pub');

    expect(view.record.id).toBe(RECORD_ID);
    expect(view.attachments).toHaveLength(1);
    expect(view.attachments[0].signedUrl).toBe('https://signed-get'); // attachment served signed
    expect(presigner.presignDownload).toHaveBeenCalledWith({key: 'record-attachments/rec-pub/abc.pdf'});
    // blocking read audit, autonomous (no trx)
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({action: AuditAction.RecordRead, entityId: RECORD_ID}),
    );
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect((audit.record as jest.Mock).mock.calls[0]).toHaveLength(1); // no conn ⇒ autonomous
  });

  it('404 for a cross-owner / admin caller (scoped finder returns null)', async () => {
    findByPublicIdForReader.mockResolvedValue(null);
    await expect(service.getRecordForCaller(adminCaller, 'rec-pub')).rejects.toBe(MedicalRecordNotFoundError);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('fails the read when the blocking audit rejects (audit-failure-fails-access)', async () => {
    findByPublicIdForReader.mockResolvedValue(record());
    audit.record.mockRejectedValue(AuditWriteFailedError);
    await expect(service.getRecordForCaller(patientCaller, 'rec-pub')).rejects.toBe(AuditWriteFailedError);
  });
});

// ─────────────────────────────── update: edit vs amend ───────────────────────────────
describe('updateRecord', () => {
  it('< 24h: edits in place + audits record.update inside the trx', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    lockByPublicIdForWriter.mockResolvedValue(record({createdAt: new Date()}));
    updateInPlace.mockResolvedValue(record({diagnosisText: 'flu'}));

    const view = await service.updateRecord(doctorCaller, 'rec-pub', {diagnosisText: 'flu'});

    expect(updateInPlace).toHaveBeenCalledWith(RECORD_ID, {diagnosisText: 'flu'}, trx);
    expect(insertAmendment).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({action: AuditAction.RecordUpdate}), trx);
    expect(view.record.diagnosisText).toBe('flu');
    expect(trx.commit).toHaveBeenCalled();
  });

  it('>= 24h: appends an amendment (never overwrites), marks amended + audits record.amend', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    lockByPublicIdForWriter.mockResolvedValue(record({createdAt: addTime(-25, 'h')}));
    insertAmendment.mockResolvedValue(new MedicalRecordAmendment({id: 55, recordId: RECORD_ID}));
    markAmended.mockResolvedValue(record({isAmended: true}));

    const view = await service.updateRecord(doctorCaller, 'rec-pub', {diagnosisText: 'flu', amendmentReason: 'typo'});

    expect(insertAmendment).toHaveBeenCalledWith(
      {recordId: RECORD_ID, amendedBy: DOCTOR_USER_ID, amendmentReason: 'typo', clinical: {diagnosisText: 'flu'}},
      trx,
    );
    expect(updateInPlace).not.toHaveBeenCalled(); // base clinical fields freeze
    expect(markAmended).toHaveBeenCalledWith(RECORD_ID, trx);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({action: AuditAction.RecordAmend, metadata: expect.objectContaining({amendmentId: 55})}),
      trx,
    );
    expect(view.record.isAmended).toBe(true);
  });

  it('>= 24h without an amendmentReason → 400 AmendmentReasonRequired (rolls back, no writes)', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    lockByPublicIdForWriter.mockResolvedValue(record({createdAt: addTime(-25, 'h')}));

    await expect(service.updateRecord(doctorCaller, 'rec-pub', {diagnosisText: 'flu'})).rejects.toBe(AmendmentReasonRequiredError);
    expect(insertAmendment).not.toHaveBeenCalled();
    expect(trx.rollback).toHaveBeenCalled();
  });

  it('404 when the caller is not the assigned doctor (writer-scoped lock returns null)', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    lockByPublicIdForWriter.mockResolvedValue(null); // a patient / cross-owner doctor

    await expect(service.updateRecord(patientCaller, 'rec-pub', {diagnosisText: 'x'})).rejects.toBe(MedicalRecordNotFoundError);
    expect(trx.rollback).toHaveBeenCalled();
  });

  it('400 ValidationError when no clinical field is supplied (before any trx work)', async () => {
    await expect(service.updateRecord(doctorCaller, 'rec-pub', {})).rejects.toMatchObject({code: 'ValidationError', statusCode: 400});
    expect(dbTransaction).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────── amendments list ───────────────────────────────
describe('listAmendments', () => {
  it('returns the amendments and awaits a read audit (doctor or patient)', async () => {
    findByPublicIdForReader.mockResolvedValue(record());
    listAmendmentsByRecordId.mockResolvedValue([new MedicalRecordAmendment({id: 1, recordId: RECORD_ID})]);

    const out = await service.listAmendments(patientCaller, 'rec-pub');

    expect(out).toHaveLength(1);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({action: AuditAction.RecordRead}));
  });

  it('404 for a cross-owner / admin caller', async () => {
    findByPublicIdForReader.mockResolvedValue(null);
    await expect(service.listAmendments(adminCaller, 'rec-pub')).rejects.toBe(MedicalRecordNotFoundError);
  });
});

// ─────────────────────────────── attachments ───────────────────────────────
describe('attachments', () => {
  it('upload-url: 404 when caller is not the assigned doctor', async () => {
    findByPublicIdForWriter.mockResolvedValue(null);
    await expect(service.createUploadUrl(patientCaller, 'rec-pub', {fileType: 'application/pdf'})).rejects.toBe(MedicalRecordNotFoundError);
  });

  it('upload-url: 400 InvalidFileType for a type outside the allow-list', async () => {
    findByPublicIdForWriter.mockResolvedValue(record());
    await expect(service.createUploadUrl(doctorCaller, 'rec-pub', {fileType: 'application/zip'})).rejects.toBe(InvalidFileTypeError);
    expect(presigner.presignUpload).not.toHaveBeenCalled();
  });

  it('upload-url: mints a namespaced presigned PUT + audits', async () => {
    findByPublicIdForWriter.mockResolvedValue(record());
    const result = await service.createUploadUrl(doctorCaller, 'rec-pub', {fileType: 'application/pdf'});
    expect(presigner.buildKey).toHaveBeenCalledWith('record-attachments', 'rec-pub', 'pdf');
    expect(result.uploadUrl).toBe('https://up');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({action: AuditAction.RecordAttachmentAdd}));
  });

  it('add: 400 InvalidStorageKey when the key is outside the record namespace', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    lockByPublicIdForWriter.mockResolvedValue(record());
    await expect(
      service.addAttachment(doctorCaller, 'rec-pub', {fileUrl: 'record-attachments/OTHER/x.pdf', fileType: 'application/pdf'}),
    ).rejects.toBe(InvalidStorageKeyError);
    expect(insertAttachment).not.toHaveBeenCalled();
    expect(trx.rollback).toHaveBeenCalled();
  });

  it('add: records the key inside the trx + returns a fresh signed GET', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    lockByPublicIdForWriter.mockResolvedValue(record());
    insertAttachment.mockResolvedValue(attachment());

    const view = await service.addAttachment(doctorCaller, 'rec-pub', {
      fileUrl: 'record-attachments/rec-pub/abc.pdf',
      fileType: 'application/pdf',
    });

    expect(insertAttachment).toHaveBeenCalledWith(
      {recordId: RECORD_ID, fileUrl: 'record-attachments/rec-pub/abc.pdf', fileType: 'application/pdf', description: null},
      trx,
    );
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({action: AuditAction.RecordAttachmentAdd}), trx);
    expect(view.signedUrl).toBe('https://signed-get');
  });

  it('delete: 404 RecordAttachmentNotFound when the attachment is not on this record', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    lockByPublicIdForWriter.mockResolvedValue(record());
    findAttachmentForRecord.mockResolvedValue(null);
    await expect(service.removeAttachment(doctorCaller, 'rec-pub', 'att-pub')).rejects.toBe(RecordAttachmentNotFoundError);
    expect(softDeleteAttachment).not.toHaveBeenCalled();
    expect(trx.rollback).toHaveBeenCalled();
  });

  it('delete: soft-deletes + audits record.attachment.remove inside the trx', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    lockByPublicIdForWriter.mockResolvedValue(record());
    findAttachmentForRecord.mockResolvedValue(attachment());

    await service.removeAttachment(doctorCaller, 'rec-pub', 'att-pub');

    expect(softDeleteAttachment).toHaveBeenCalledWith(301, trx);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({action: AuditAction.RecordAttachmentRemove}), trx);
    expect(trx.commit).toHaveBeenCalled();
  });

  it('delete: 404 record when the caller is not the assigned doctor', async () => {
    const trx = makeTrx();
    dbTransaction.mockResolvedValue(trx);
    lockByPublicIdForWriter.mockResolvedValue(null);
    await expect(service.removeAttachment(patientCaller, 'rec-pub', 'att-pub')).rejects.toBe(MedicalRecordNotFoundError);
  });
});

// ─────────────────────────────── patient list (RECORDS_PORT source) ───────────────────────────────
describe('listForPatient', () => {
  it('delegates to the patient-scoped keyset read and awaits a blocking access audit', async () => {
    const page = {data: [record(), record({id: 78})], meta: {nextCursor: null, hasMore: false, count: 2}};
    listByPatientId.mockResolvedValue(page);

    const out = await service.listForPatient(PATIENT_PROFILE_ID, DOCTOR_USER_ID, {limit: 20});

    expect(listByPatientId).toHaveBeenCalledWith(PATIENT_PROFILE_ID, {limit: 20});
    expect(out).toBe(page);
    // Clinical access is audited BEFORE returning: actor = verified subject, entity = the patient,
    // metadata carries the disclosed count. Autonomous (no trx) — a read, like getRecordForCaller.
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: DOCTOR_USER_ID,
        action: AuditAction.RecordsListed,
        entityType: AuditEntityType.MedicalRecord,
        entityId: PATIENT_PROFILE_ID,
        metadata: {count: 2},
      }),
    );
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect((audit.record as jest.Mock).mock.calls[0]).toHaveLength(1); // no conn ⇒ autonomous
  });

  it('fails the list when the blocking audit rejects (audit-failure-fails-access)', async () => {
    listByPatientId.mockResolvedValue({data: [record()], meta: {nextCursor: null, hasMore: false, count: 1}});
    audit.record.mockRejectedValue(AuditWriteFailedError);

    await expect(service.listForPatient(PATIENT_PROFILE_ID, DOCTOR_USER_ID, {limit: 20})).rejects.toBe(
      AuditWriteFailedError,
    );
  });
});
