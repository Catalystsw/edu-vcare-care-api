import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {MedicalRecord} from '../entity/medical-record.entity';
import type {
  ClinicalFields,
  InsertMedicalRecordInput,
  MedicalRecordRow,
  Page,
  RecordCursor,
  RecordPageParams,
} from '../types';
import {InvalidCursorError} from '../errors';

// Explicit projection — NEVER `SELECT *` (CLAUDE.md §5.4, §16). Qualified with the `mr` alias so
// the read helpers can join the related tables for their public_ids (external addressing) and the
// owner user_ids (server-side ownership) without ambiguity.
const MEDICAL_RECORD_COLUMNS = [
  'mr.id',
  'mr.public_id',
  'mr.consultation_id',
  'mr.patient_id',
  'mr.doctor_id',
  'mr.chief_complaint',
  'mr.examination_notes',
  'mr.diagnosis_text',
  'mr.diagnosis_code',
  'mr.treatment_plan',
  'mr.follow_up_in_days',
  'mr.is_amended',
  'mr.created_at',
  'mr.updated_at',
  'mr.deleted_at',
] as const;

// Public-id joins appended to read projections (spec §3.2 — external addressing by UUID). One
// index-backed join each; no N+1.
const PUBLIC_ID_JOINS = [
  'c.public_id as consultation_public_id',
  'pp.public_id as patient_public_id',
  'dp.public_id as doctor_public_id',
] as const;

const READ_COLUMNS = [...MEDICAL_RECORD_COLUMNS, ...PUBLIC_ID_JOINS];

// Base read builder: the record joined to its consultation/patient/doctor. `pp.user_id`/
// `dp.user_id` are used ONLY for the server-side ownership predicate (never selected into the DTO).
function base(conn: Knex): Knex.QueryBuilder {
  return conn('medical_records as mr')
    .leftJoin('consultations as c', 'c.id', 'mr.consultation_id')
    .leftJoin('patient_profiles as pp', 'pp.id', 'mr.patient_id')
    .leftJoin('doctor_profiles as dp', 'dp.id', 'mr.doctor_id');
}

function toEntity(row: MedicalRecordRow): MedicalRecord {
  return new MedicalRecord({
    id: Number(row.id),
    publicId: row.public_id,
    consultationId: Number(row.consultation_id),
    patientId: Number(row.patient_id),
    doctorId: Number(row.doctor_id),
    chiefComplaint: row.chief_complaint,
    examinationNotes: row.examination_notes,
    diagnosisText: row.diagnosis_text,
    diagnosisCode: row.diagnosis_code,
    treatmentPlan: row.treatment_plan,
    followUpInDays: row.follow_up_in_days === null ? null : Number(row.follow_up_in_days),
    isAmended: row.is_amended,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    consultationPublicId: row.consultation_public_id ?? '',
    patientPublicId: row.patient_public_id ?? '',
    doctorPublicId: row.doctor_public_id ?? '',
  });
}

// Map the (partial) clinical patch to a snake_case column patch, skipping `undefined` keys so an
// omitted field is untouched. `null` is a real value (clearing a field) and is written.
function clinicalToColumns(clinical: ClinicalFields): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (clinical.chiefComplaint !== undefined) patch.chief_complaint = clinical.chiefComplaint;
  if (clinical.examinationNotes !== undefined) patch.examination_notes = clinical.examinationNotes;
  if (clinical.diagnosisText !== undefined) patch.diagnosis_text = clinical.diagnosisText;
  if (clinical.diagnosisCode !== undefined) patch.diagnosis_code = clinical.diagnosisCode;
  if (clinical.treatmentPlan !== undefined) patch.treatment_plan = clinical.treatmentPlan;
  if (clinical.followUpInDays !== undefined) patch.follow_up_in_days = clinical.followUpInDays;
  return patch;
}

// INSERT the record (ids resolved by the service from the completed consultation), RETURNING the
// row. Composes into the caller's transaction via `conn` (the insert + the audit row commit
// together). A duplicate for the consultation raises SQLSTATE 23505 from
// uq_medical_records_consultation_id — the service maps it to 409 MedicalRecordExists. The RETURNING
// row carries no joins; the service sets the public ids from the already-loaded consultation.
export async function insertRecord(
  input: InsertMedicalRecordInput,
  conn: Knex = db,
): Promise<MedicalRecord> {
  const [row] = (await conn('medical_records')
    .insert({
      consultation_id: input.consultationId,
      patient_id: input.patientId,
      doctor_id: input.doctorId,
      ...clinicalToColumns(input.clinical),
    })
    .returning('*')) as MedicalRecordRow[];
  return toEntity(row);
}

// Advisory existence check for POST /consultations/{id}/record (spec §4 rule 2). The DB unique
// index is the real arbiter of the race; this returns the friendly 409 for the common case.
export async function findByConsultationId(
  consultationId: number,
  conn: Knex = db,
): Promise<MedicalRecord | null> {
  const row = (await base(conn)
    .select(READ_COLUMNS)
    .where('mr.consultation_id', consultationId)
    .whereNull('mr.deleted_at')
    .first()) as MedicalRecordRow | undefined;
  return row ? toEntity(row) : null;
}

// READ ownership finder (spec §4 rule 7): the record addressed by `publicId` ONLY if the caller is
// its patient (pp.user_id) OR its assigned doctor (dp.user_id). An empty result → the service's
// 404 (cross-owner + admin never distinguish "missing" from "not yours"). Scoped query, never a
// fetch-then-compare that could leak existence.
export async function findByPublicIdForReader(
  publicId: string,
  actorUserId: number,
  conn: Knex = db,
): Promise<MedicalRecord | null> {
  const row = (await base(conn)
    .select(READ_COLUMNS)
    .where('mr.public_id', publicId)
    .whereNull('mr.deleted_at')
    .where((q) => q.where('pp.user_id', actorUserId).orWhere('dp.user_id', actorUserId))
    .first()) as MedicalRecordRow | undefined;
  return row ? toEntity(row) : null;
}

// WRITE ownership finder, NON-locking (spec §4 rule 3): the record addressed by `publicId` ONLY if
// the caller is its ASSIGNED DOCTOR (dp.user_id). Used by the attachment upload-url path (no
// transaction). A patient or cross-owner doctor → null → 404 (never 403).
export async function findByPublicIdForWriter(
  publicId: string,
  actorUserId: number,
  conn: Knex = db,
): Promise<MedicalRecord | null> {
  const row = (await base(conn)
    .select(READ_COLUMNS)
    .where('mr.public_id', publicId)
    .whereNull('mr.deleted_at')
    .where('dp.user_id', actorUserId)
    .first()) as MedicalRecordRow | undefined;
  return row ? toEntity(row) : null;
}

// WRITE ownership finder (spec §4 rule 3): the record addressed by `publicId` ONLY if the caller is
// its ASSIGNED DOCTOR (dp.user_id). Row-locking (FOR UPDATE OF mr) for the edit/amend transaction.
// A patient or cross-owner doctor → empty → 404 (never 403). Only `mr` is locked; the joined
// reference rows are not.
export async function lockByPublicIdForWriter(
  publicId: string,
  actorUserId: number,
  conn: Knex,
): Promise<MedicalRecord | null> {
  const row = (await base(conn)
    .select(READ_COLUMNS)
    .where('mr.public_id', publicId)
    .whereNull('mr.deleted_at')
    .where('dp.user_id', actorUserId)
    .forUpdate('mr')
    .first()) as MedicalRecordRow | undefined;
  return row ? toEntity(row) : null;
}

// Re-read a record by internal id with joins — the read-back after any write, so the DTO gets fresh
// public ids/updated_at.
export async function reReadById(id: number, conn: Knex = db): Promise<MedicalRecord> {
  const row = (await base(conn)
    .select(READ_COLUMNS)
    .where('mr.id', id)
    .first()) as MedicalRecordRow;
  return toEntity(row);
}

// In-place edit of the base clinical fields (< 24h path — spec §4 rule 4). Bumps updated_at; the
// caller has already row-locked via lockByPublicIdForWriter. Returns the fresh joined row.
export async function updateInPlace(
  id: number,
  clinical: ClinicalFields,
  conn: Knex = db,
): Promise<MedicalRecord> {
  await conn('medical_records')
    .where('id', id)
    .update({...clinicalToColumns(clinical), updated_at: conn.fn.now()});
  return reReadById(id, conn);
}

// Mark the record amended (>= 24h path — spec §4 rule 4): set is_amended = true, bump updated_at.
// The base clinical fields are NOT touched (they freeze). Returns the fresh joined row.
export async function markAmended(id: number, conn: Knex = db): Promise<MedicalRecord> {
  await conn('medical_records')
    .where('id', id)
    .update({is_amended: true, updated_at: conn.fn.now()});
  return reReadById(id, conn);
}

// GET /patients/{id}/records — the patient's records, keyset over (created_at DESC, id DESC).
// Index-backed by idx_medical_records_patient_id; filters deleted_at IS NULL (no N+1). Fetches
// limit+1 to compute hasMore.
export async function listByPatientId(
  patientId: number,
  page: RecordPageParams,
  conn: Knex = db,
): Promise<Page<MedicalRecord>> {
  const query = base(conn)
    .select(READ_COLUMNS)
    .where('mr.patient_id', patientId)
    .whereNull('mr.deleted_at');

  if (page.cursor) {
    const {createdAt, id} = decodeCursor(page.cursor);
    query.whereRaw('(mr.created_at, mr.id) < (?, ?)', [createdAt, id]);
  }

  query.orderBy('mr.created_at', 'desc').orderBy('mr.id', 'desc').limit(page.limit + 1);

  const rows = (await query) as MedicalRecordRow[];
  const hasMore = rows.length > page.limit;
  const data = (hasMore ? rows.slice(0, page.limit) : rows).map(toEntity);

  let nextCursor: string | null = null;
  if (hasMore && data.length > 0) {
    const last = data[data.length - 1];
    nextCursor = encodeCursor({createdAt: last.createdAt.toISOString(), id: last.id});
  }

  return {data, meta: {nextCursor, hasMore, count: data.length}};
}

// Opaque keyset cursor over (created_at DESC, id DESC).
function encodeCursor(cursor: RecordCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): RecordCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as RecordCursor).createdAt === 'string' &&
      typeof (parsed as RecordCursor).id === 'number'
    ) {
      return parsed as RecordCursor;
    }
  } catch {
    throw InvalidCursorError;
  }
  throw InvalidCursorError;
}
