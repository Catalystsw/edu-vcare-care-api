import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {RecordAttachment} from '../entity/record-attachment.entity';
import type {InsertAttachmentInput, RecordAttachmentRow} from '../types';

// Explicit projection — NEVER `SELECT *`.
const ATTACHMENT_COLUMNS = [
  'id',
  'public_id',
  'record_id',
  'file_url',
  'file_type',
  'description',
  'created_at',
  'deleted_at',
] as const;

function toEntity(row: RecordAttachmentRow): RecordAttachment {
  return new RecordAttachment({
    id: Number(row.id),
    publicId: row.public_id,
    recordId: Number(row.record_id),
    fileUrl: row.file_url,
    fileType: row.file_type,
    description: row.description,
    createdAt: row.created_at,
    deletedAt: row.deleted_at,
  });
}

// Insert one attachment (the validated, namespaced key). Composes into the caller's transaction via
// `conn` so the row + audit commit atomically.
export async function insertAttachment(
  input: InsertAttachmentInput,
  conn: Knex = db,
): Promise<RecordAttachment> {
  const [row] = (await conn('record_attachments')
    .insert({
      record_id: input.recordId,
      file_url: input.fileUrl,
      file_type: input.fileType,
      description: input.description,
    })
    .returning('*')) as RecordAttachmentRow[];
  return toEntity(row);
}

// The live (non-deleted) attachments for a record — embedded in GET /records/{id}. Index-backed by
// idx_record_attachments_record_id; filters deleted_at IS NULL (no N+1). Oldest-first.
export async function listByRecordId(
  recordId: number,
  conn: Knex = db,
): Promise<RecordAttachment[]> {
  const rows = (await conn('record_attachments')
    .select(ATTACHMENT_COLUMNS)
    .where('record_id', recordId)
    .whereNull('deleted_at')
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')) as RecordAttachmentRow[];
  return rows.map(toEntity);
}

// DELETE /records/{id}/attachments/{aid} lookup: the live attachment addressed by `publicId` AND
// belonging to `recordId`. An attachment on another record → null → 404 (never cross-record leak).
export async function findByPublicIdForRecord(
  publicId: string,
  recordId: number,
  conn: Knex = db,
): Promise<RecordAttachment | null> {
  const row = (await conn('record_attachments')
    .select(ATTACHMENT_COLUMNS)
    .where('public_id', publicId)
    .where('record_id', recordId)
    .whereNull('deleted_at')
    .first()) as RecordAttachmentRow | undefined;
  return row ? toEntity(row) : null;
}

// Soft-delete one attachment (spec §4 rule 11 — hard delete never exposed). Composes into `conn`.
export async function softDeleteById(id: number, conn: Knex = db): Promise<void> {
  await conn('record_attachments').where('id', id).update({deleted_at: conn.fn.now()});
}
