import type {Knex} from 'knex';
import {inject, injectable} from 'tsyringe';
import {TOKENS} from '../../../lib/di/tokens';
import {db} from '../../../lib/knex/knex';
import type {StoragePresigner} from '../../../lib/storage/storage.presigner';
import {addTime, isPast} from '../../../pkg/utils/time';
import type {AuditService} from '../../audit/service/audit.service';
import {AuditAction, AuditEntityType} from '../../audit/enums';
import type {AuditEntry, AuditMetadata} from '../../audit/types';
import {ConsultationStatus} from '../../consultations/enums';
import type {ConsultationsService} from '../../consultations/service/consultation.service';
import {CONSULTATIONS_SERVICE} from '../../consultations/tokens';
import type {DoctorsService} from '../../doctors/service/doctors.service';
import {DOCTORS_SERVICE} from '../../doctors/tokens';
import type {MedicalRecordCreateDto} from '../dto/medical-record-create.dto';
import type {MedicalRecordUpdateDto} from '../dto/medical-record-update.dto';
import type {RecordAttachmentCreateDto} from '../dto/record-attachment-create.dto';
import type {UploadUrlRequestDto} from '../dto/upload-url-request.dto';
import type {MedicalRecord} from '../entity/medical-record.entity';
import type {MedicalRecordAmendment} from '../entity/medical-record-amendment.entity';
import type {RecordAttachment} from '../entity/record-attachment.entity';
import {ALLOWED_ATTACHMENT_TYPES, ATTACHMENT_KEY_PREFIX, EDIT_WINDOW_HOURS} from '../enums';
import {
  AmendmentReasonRequiredError,
  ConsultationNotCompletedError,
  ConsultationNotFoundError,
  InvalidFileTypeError,
  InvalidStorageKeyError,
  MedicalRecordExistsError,
  MedicalRecordNotFoundError,
  NoFieldsToUpdateError,
  RecordAttachmentNotFoundError,
} from '../errors';
import * as amendmentRepo from '../repository/medical-record-amendment.repository';
import * as attachmentRepo from '../repository/record-attachment.repository';
import * as recordRepo from '../repository/medical-record.repository';
import {STORAGE_PRESIGNER} from '../tokens';
import type {AttachmentView, ClinicalFields, Page, RecordCaller, RecordPageParams, RecordView} from '../types';

// Postgres unique_violation — a concurrent create losing the uq_medical_records_consultation_id race.
const PG_UNIQUE_VIOLATION = '23505';

// The clinical core (spec §4). Owns transactions, the 24h edit-vs-amend branch, the
// completed-consultation + assigned-doctor gates, server-side ownership resolution, the BLOCKING
// audit calls (reads await; writes compose into the trx), and lib/storage presigning. Throws
// AppError; returns RecordView (entity + signed attachments) — the controller maps to the DTO.
// Ownership is resolved server-side from the verified JWT; X-User-Id is never trusted (CLAUDE.md §14).
@injectable()
export class RecordsService {
  constructor(
    @inject(CONSULTATIONS_SERVICE) private readonly consultations: ConsultationsService,
    @inject(DOCTORS_SERVICE) private readonly doctors: DoctorsService,
    @inject(TOKENS.AuditService) private readonly audit: AuditService,
    @inject(STORAGE_PRESIGNER) private readonly presigner: StoragePresigner,
  ) {}

  // ======================================================================================
  // POST /consultations/{id}/record — create (assigned doctor; completed consultation; one only)
  // ======================================================================================
  async createRecord(
    caller: RecordCaller,
    consultationPublicId: string,
    dto: MedicalRecordCreateDto,
  ): Promise<RecordView> {
    // The consultation is the source of patient_id/doctor_id and the completed-status gate.
    const consultation = await this.consultations.getForRecordAccess(consultationPublicId);
    if (!consultation) throw ConsultationNotFoundError;

    // rule 3 — only the ASSIGNED doctor writes. Resolve the caller's doctor profile server-side and
    // compare to the consultation's doctor_id; any mismatch (incl. a patient/admin/other doctor) is
    // a 404, never 403 (no existence leak).
    const doctorProfile = await this.doctors.getProfileByUserId(caller.userId);
    if (!doctorProfile || doctorProfile.id !== consultation.doctorId) {
      throw ConsultationNotFoundError;
    }

    // rule 1 — a record exists only for a completed consultation.
    if (consultation.status !== ConsultationStatus.Completed) {
      throw ConsultationNotCompletedError;
    }

    // rule 2 — one record per consultation (advisory; the unique index is the real arbiter).
    const existing = await recordRepo.findByConsultationId(consultation.id);
    if (existing) throw MedicalRecordExistsError;

    const clinical = this.clinicalFrom(dto);

    const trx = await db.transaction();
    let record: MedicalRecord;
    try {
      record = await recordRepo.insertRecord(
        {consultationId: consultation.id, patientId: consultation.patientId, doctorId: consultation.doctorId, clinical},
        trx,
      );
      await this.audit.record(
        this.entry(caller, AuditAction.RecordCreate, AuditEntityType.MedicalRecord, record.id, {
          recordId: record.id,
          consultationId: consultation.id,
          patientId: consultation.patientId,
        }),
        trx,
      );
      await trx.commit();
    } catch (err) {
      await trx.rollback();
      throw this.mapUniqueViolation(err);
    }

    // The INSERT RETURNING has no joins; set the public ids from the already-loaded consultation.
    record.consultationPublicId = consultation.publicId;
    record.patientPublicId = consultation.patientPublicId;
    record.doctorPublicId = consultation.doctorPublicId;
    return {record, attachments: []};
  }

  // ======================================================================================
  // GET /records/{id} — assigned doctor OR the record's patient (cross-owner/admin → 404)
  // ======================================================================================
  async getRecordForCaller(caller: RecordCaller, publicId: string): Promise<RecordView> {
    const record = await recordRepo.findByPublicIdForReader(publicId, caller.userId);
    if (!record) throw MedicalRecordNotFoundError;

    const attachments = await this.loadAttachments(record.id);

    // Blocking read audit — AWAITED before the clinical payload is returned; a failure fails the
    // read (spec §4 rule 9). Metadata is ids/context only.
    await this.audit.record(
      this.entry(caller, AuditAction.RecordRead, AuditEntityType.MedicalRecord, record.id, {
        recordId: record.id,
        consultationId: record.consultationId,
      }),
    );
    return {record, attachments};
  }

  // ======================================================================================
  // PATCH /records/{id} — assigned doctor; < 24h edit in place, >= 24h append-only amendment
  // ======================================================================================
  async updateRecord(
    caller: RecordCaller,
    publicId: string,
    dto: MedicalRecordUpdateDto,
  ): Promise<RecordView> {
    const clinical = this.clinicalFrom(dto);
    if (!this.hasAnyClinicalField(clinical)) throw NoFieldsToUpdateError;

    const trx = await db.transaction();
    let updated: MedicalRecord;
    try {
      const record = await recordRepo.lockByPublicIdForWriter(publicId, caller.userId, trx);
      if (!record) throw MedicalRecordNotFoundError;

      // The 24h boundary (ADR 0004), computed via pkg/utils/time — never inline ms math. The clock
      // is anchored on created_at: within the window we edit in place; at/after it we freeze +amend.
      const editCutoff = addTime(EDIT_WINDOW_HOURS, 'h', record.createdAt);
      const isWithinEditWindow = !isPast(editCutoff);

      if (isWithinEditWindow) {
        updated = await recordRepo.updateInPlace(record.id, clinical, trx);
        await this.audit.record(
          this.entry(caller, AuditAction.RecordUpdate, AuditEntityType.MedicalRecord, record.id, {
            recordId: record.id,
          }),
          trx,
        );
      } else {
        // >= 24h — the append-only amend path. `amendmentReason` is required (rule 4).
        if (!dto.amendmentReason) throw AmendmentReasonRequiredError;
        const amendment = await amendmentRepo.insertAmendment(
          {recordId: record.id, amendedBy: caller.userId, amendmentReason: dto.amendmentReason, clinical},
          trx,
        );
        updated = await recordRepo.markAmended(record.id, trx);
        await this.audit.record(
          this.entry(caller, AuditAction.RecordAmend, AuditEntityType.MedicalRecord, record.id, {
            recordId: record.id,
            amendmentId: amendment.id,
          }),
          trx,
        );
      }
      await trx.commit();
    } catch (err) {
      await trx.rollback();
      throw err;
    }

    const attachments = await this.loadAttachments(updated.id);
    return {record: updated, attachments};
  }

  // ======================================================================================
  // GET /records/{id}/amendments — assigned doctor OR patient; array newest-first
  // ======================================================================================
  async listAmendments(caller: RecordCaller, publicId: string): Promise<MedicalRecordAmendment[]> {
    const record = await recordRepo.findByPublicIdForReader(publicId, caller.userId);
    if (!record) throw MedicalRecordNotFoundError;

    const amendments = await amendmentRepo.listByRecordId(record.id);

    await this.audit.record(
      this.entry(caller, AuditAction.RecordRead, AuditEntityType.MedicalRecord, record.id, {
        recordId: record.id,
      }),
    );
    return amendments;
  }

  // ======================================================================================
  // Attachments — assigned doctor only; signed URLs only (ADR 0006)
  // ======================================================================================

  // POST /records/{id}/attachments/upload-url — mint a presigned PUT + namespaced key.
  async createUploadUrl(caller: RecordCaller, publicId: string, dto: UploadUrlRequestDto) {
    const record = await recordRepo.findByPublicIdForWriter(publicId, caller.userId);
    if (!record) throw MedicalRecordNotFoundError;

    const ext = ALLOWED_ATTACHMENT_TYPES[dto.fileType];
    if (!ext) throw InvalidFileTypeError;

    const key = this.presigner.buildKey(ATTACHMENT_KEY_PREFIX, record.publicId, ext);
    const result = await this.presigner.presignUpload({key, contentType: dto.fileType});

    await this.audit.record(
      this.entry(caller, AuditAction.RecordAttachmentAdd, AuditEntityType.RecordAttachment, null, {
        recordId: record.id,
      }),
    );
    return result;
  }

  // POST /records/{id}/attachments — record the (namespaced) key; return it with a fresh signed GET.
  async addAttachment(
    caller: RecordCaller,
    publicId: string,
    dto: RecordAttachmentCreateDto,
  ): Promise<AttachmentView> {
    const trx = await db.transaction();
    let attachment: RecordAttachment;
    try {
      const record = await recordRepo.lockByPublicIdForWriter(publicId, caller.userId, trx);
      if (!record) throw MedicalRecordNotFoundError;

      // The key MUST live in this record's namespace (spec §4 rule 10 — 400 InvalidStorageKey).
      const namespace = `${ATTACHMENT_KEY_PREFIX}/${record.publicId}/`;
      if (!dto.fileUrl.startsWith(namespace)) throw InvalidStorageKeyError;

      attachment = await attachmentRepo.insertAttachment(
        {recordId: record.id, fileUrl: dto.fileUrl, fileType: dto.fileType, description: dto.description ?? null},
        trx,
      );
      await this.audit.record(
        this.entry(caller, AuditAction.RecordAttachmentAdd, AuditEntityType.RecordAttachment, attachment.id, {
          recordId: record.id,
          attachmentId: attachment.id,
        }),
        trx,
      );
      await trx.commit();
    } catch (err) {
      await trx.rollback();
      throw err;
    }

    return {attachment, signedUrl: await this.presigner.presignDownload({key: attachment.fileUrl})};
  }

  // DELETE /records/{id}/attachments/{aid} — soft-delete (204).
  async removeAttachment(caller: RecordCaller, publicId: string, attachmentPublicId: string): Promise<void> {
    const trx = await db.transaction();
    try {
      const record = await recordRepo.lockByPublicIdForWriter(publicId, caller.userId, trx);
      if (!record) throw MedicalRecordNotFoundError;

      const attachment = await attachmentRepo.findByPublicIdForRecord(attachmentPublicId, record.id, trx);
      if (!attachment) throw RecordAttachmentNotFoundError;

      await attachmentRepo.softDeleteById(attachment.id, trx);
      await this.audit.record(
        this.entry(caller, AuditAction.RecordAttachmentRemove, AuditEntityType.RecordAttachment, attachment.id, {
          recordId: record.id,
          attachmentId: attachment.id,
        }),
        trx,
      );
      await trx.commit();
    } catch (err) {
      await trx.rollback();
      throw err;
    }
  }

  // ======================================================================================
  // GET /patients/{id}/records — the patient's record history (bound behind patients' RECORDS_PORT)
  // ======================================================================================
  // NOTE: the ACCESS check (self OR assigned doctor; cross-owner → 404) is performed by
  // PatientService.assertRecordAccess BEFORE this runs; the resolved `patientId` is never
  // client-supplied. This method only lists (no attachments — a list omits them to avoid N+1;
  // fetch GET /records/{id} for the signed attachments). `actorUserId` is threaded from the
  // patients access-check seam (the verified JWT subject) so this treating-physician history read
  // is audited like every other clinical access: the audit is AWAITED before the DTOs leave, and a
  // failed audit fails the read (CLAUDE.md §13, spec §4 rule 9).
  async listForPatient(
    patientId: number,
    actorUserId: number,
    params: RecordPageParams,
  ): Promise<Page<MedicalRecord>> {
    const page = await recordRepo.listByPatientId(patientId, params);
    await this.audit.record({
      actorUserId,
      action: AuditAction.RecordsListed,
      entityType: AuditEntityType.MedicalRecord,
      entityId: patientId,
      metadata: {count: page.data.length},
    });
    return page;
  }

  // ======================================================================================
  // internals
  // ======================================================================================

  // Load a record's live attachments, each with a freshly-minted per-request signed GET (never
  // stored/logged — ADR 0006). Bounded per record; the presign is cheap + parallel.
  private async loadAttachments(recordId: number): Promise<AttachmentView[]> {
    const attachments = await attachmentRepo.listByRecordId(recordId);
    return Promise.all(
      attachments.map(async (attachment) => ({
        attachment,
        signedUrl: await this.presigner.presignDownload({key: attachment.fileUrl}),
      })),
    );
  }

  // Whitelist the DTO down to the clinical fields (read-only view of the request body — CLAUDE.md
  // rule: DTOs are read-only). Identity/relationship keys are never among them.
  private clinicalFrom(dto: MedicalRecordCreateDto | MedicalRecordUpdateDto): ClinicalFields {
    const clinical: ClinicalFields = {};
    if (dto.chiefComplaint !== undefined) clinical.chiefComplaint = dto.chiefComplaint;
    if (dto.examinationNotes !== undefined) clinical.examinationNotes = dto.examinationNotes;
    if (dto.diagnosisText !== undefined) clinical.diagnosisText = dto.diagnosisText;
    if (dto.diagnosisCode !== undefined) clinical.diagnosisCode = dto.diagnosisCode;
    if (dto.treatmentPlan !== undefined) clinical.treatmentPlan = dto.treatmentPlan;
    if (dto.followUpInDays !== undefined) clinical.followUpInDays = dto.followUpInDays;
    return clinical;
  }

  private hasAnyClinicalField(clinical: ClinicalFields): boolean {
    return Object.keys(clinical).length > 0;
  }

  // Build one audit entry (actorUserId is the verified JWT subject — never client input).
  private entry(
    caller: RecordCaller,
    action: AuditAction,
    entityType: AuditEntityType,
    entityId: number | null,
    metadata: AuditMetadata,
  ): AuditEntry {
    return {actorUserId: caller.userId, action, entityType, entityId, metadata};
  }

  // Map a pg unique-violation (23505 from uq_medical_records_consultation_id) to 409
  // MedicalRecordExists; any other error propagates unchanged (spec §4 rule 2).
  private mapUniqueViolation(err: unknown): unknown {
    if (typeof err === 'object' && err !== null && (err as {code?: string}).code === PG_UNIQUE_VIOLATION) {
      return MedicalRecordExistsError;
    }
    return err;
  }
}
