// Plain domain object (CLAUDE.md §5.1) — mirrors one `record_attachments` row. `fileUrl` is the
// object-storage KEY (never surfaced raw; the DTO exposes only a freshly-minted signed URL — ADR
// 0006). Soft-delete via `deletedAt`.
export class RecordAttachment {
  id!: number;
  publicId!: string;
  recordId!: number; // medical_records.id
  fileUrl!: string; // object-storage key — NEVER logged, never returned raw
  fileType!: string; // MIME type
  description!: string | null;
  createdAt!: Date;
  deletedAt!: Date | null;

  constructor(partial: Partial<RecordAttachment>) {
    Object.assign(this, partial);
  }
}
