import type {RecordAttachment} from '../entity/record-attachment.entity';

// Response DTO (CLAUDE.md §5.3). Exposes a freshly-minted short-lived `signedUrl` — NEVER the raw
// object-storage key (spec §6; ADR 0006). The key stays server-side; the signed URL is computed
// per request and never persisted or logged.
export class RecordAttachmentDto {
  id: string; // public_id
  signedUrl: string; // short-lived presigned GET — computed, never stored
  fileType: string;
  description: string | null;
  createdAt: string; // ISO-8601

  private constructor(entity: RecordAttachment, signedUrl: string) {
    this.id = entity.publicId;
    this.signedUrl = signedUrl;
    this.fileType = entity.fileType;
    this.description = entity.description;
    this.createdAt = entity.createdAt.toISOString();
  }

  static from(entity: RecordAttachment, signedUrl: string): RecordAttachmentDto {
    return new RecordAttachmentDto(entity, signedUrl);
  }
}
