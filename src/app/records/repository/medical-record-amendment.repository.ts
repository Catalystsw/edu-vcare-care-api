import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {MedicalRecordAmendment} from '../entity/medical-record-amendment.entity';
import type {InsertAmendmentInput, MedicalRecordAmendmentRow} from '../types';

// Explicit projection — NEVER `SELECT *`. Append-only table: this repo exposes ONLY INSERT + SELECT
// (no update/delete path exists — ADR 0004).
const AMENDMENT_COLUMNS = [
  'id',
  'public_id',
  'record_id',
  'amended_by',
  'amendment_reason',
  'chief_complaint',
  'examination_notes',
  'diagnosis_text',
  'diagnosis_code',
  'treatment_plan',
  'follow_up_in_days',
  'created_at',
] as const;

function toEntity(row: MedicalRecordAmendmentRow): MedicalRecordAmendment {
  return new MedicalRecordAmendment({
    id: Number(row.id),
    publicId: row.public_id,
    recordId: Number(row.record_id),
    amendedBy: Number(row.amended_by),
    amendmentReason: row.amendment_reason,
    chiefComplaint: row.chief_complaint,
    examinationNotes: row.examination_notes,
    diagnosisText: row.diagnosis_text,
    diagnosisCode: row.diagnosis_code,
    treatmentPlan: row.treatment_plan,
    followUpInDays: row.follow_up_in_days === null ? null : Number(row.follow_up_in_days),
    createdAt: row.created_at,
  });
}

// Append one amendment (>= 24h edit path — spec §4 rule 4). Composes into the caller's transaction
// via `conn` so the amendment + is_amended flag + audit row commit atomically. Snapshots only the
// changed clinical fields (undefined → not written → NULL column).
export async function insertAmendment(
  input: InsertAmendmentInput,
  conn: Knex = db,
): Promise<MedicalRecordAmendment> {
  const {clinical} = input;
  const [row] = (await conn('medical_record_amendments')
    .insert({
      record_id: input.recordId,
      amended_by: input.amendedBy,
      amendment_reason: input.amendmentReason,
      chief_complaint: clinical.chiefComplaint ?? null,
      examination_notes: clinical.examinationNotes ?? null,
      diagnosis_text: clinical.diagnosisText ?? null,
      diagnosis_code: clinical.diagnosisCode ?? null,
      treatment_plan: clinical.treatmentPlan ?? null,
      follow_up_in_days: clinical.followUpInDays ?? null,
    })
    .returning('*')) as MedicalRecordAmendmentRow[];
  return toEntity(row);
}

// GET /records/{id}/amendments — one record's history, NEWEST FIRST (spec §3.2; PRD #7). A plain
// array (bounded per record — deliberate non-paginated exception, spec OQ #2). Index-backed by
// idx_medical_record_amendments_record_id (record_id, created_at).
export async function listByRecordId(
  recordId: number,
  conn: Knex = db,
): Promise<MedicalRecordAmendment[]> {
  const rows = (await conn('medical_record_amendments')
    .select(AMENDMENT_COLUMNS)
    .where('record_id', recordId)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')) as MedicalRecordAmendmentRow[];
  return rows.map(toEntity);
}
