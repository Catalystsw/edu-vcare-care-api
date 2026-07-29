import type {VerificationDocument} from '../entity/verification-document.entity';

// Response DTO (CLAUDE.md §5.3). Exposes a freshly-minted short-lived `signedUrl` — NEVER the
// raw object-storage key (spec §4.6, §6; ADR 0006). The key stays server-side; the signed URL is
// computed per request and never persisted or logged.
export class VerificationDocumentResponseDto {
  id: string; // public_id
  type: string;
  signedUrl: string; // short-lived presigned GET — computed, never stored
  status: string;
  reviewNote: string | null;
  createdAt: string; // ISO-8601

  private constructor(entity: VerificationDocument, signedUrl: string) {
    this.id = entity.publicId;
    this.type = entity.type;
    this.signedUrl = signedUrl;
    this.status = entity.status;
    this.reviewNote = entity.reviewNote;
    this.createdAt = entity.createdAt.toISOString();
  }

  static from(entity: VerificationDocument, signedUrl: string): VerificationDocumentResponseDto {
    return new VerificationDocumentResponseDto(entity, signedUrl);
  }
}
