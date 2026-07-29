import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {VerificationDocument} from '../entity/verification-document.entity';
import type {CreateVerificationDocumentInput, VerificationDocumentRow} from '../types';

// Explicit projection — NEVER `SELECT *` (CLAUDE.md §5.4, §16).
const VERIFICATION_DOCUMENT_COLUMNS = [
  'id',
  'public_id',
  'doctor_id',
  'type',
  'file_url',
  'status',
  'reviewed_by',
  'review_note',
  'created_at',
  'updated_at',
  'deleted_at',
] as const;

function toEntity(row: VerificationDocumentRow): VerificationDocument {
  return new VerificationDocument({
    id: Number(row.id),
    publicId: row.public_id,
    doctorId: Number(row.doctor_id),
    type: row.type,
    fileUrl: row.file_url,
    status: row.status,
    reviewedBy: row.reviewed_by === null ? null : Number(row.reviewed_by),
    reviewNote: row.review_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  });
}

// INSERT a document by KEY (spec §4.6), RETURNING the created row. `conn` lets the service
// compose the write atomically with the audit record.
export async function insertVerificationDocument(
  input: CreateVerificationDocumentInput,
  conn: Knex = db,
): Promise<VerificationDocument> {
  const [row] = (await conn('verification_documents')
    .insert({
      doctor_id: input.doctorId,
      type: input.type,
      file_url: input.fileUrl,
      status: input.status,
    })
    .returning(VERIFICATION_DOCUMENT_COLUMNS as unknown as string[])) as VerificationDocumentRow[];
  return toEntity(row);
}

// List a doctor's documents for the application view (spec §4.6). Index-backed by
// idx_verification_documents_doctor_id (no N+1); excludes soft-deleted rows; oldest-first.
export async function findByDoctorId(
  doctorId: number,
  conn: Knex = db,
): Promise<VerificationDocument[]> {
  const rows = (await conn('verification_documents')
    .select(VERIFICATION_DOCUMENT_COLUMNS)
    .where('doctor_id', doctorId)
    .whereNull('deleted_at')
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')) as VerificationDocumentRow[];
  return rows.map(toEntity);
}
