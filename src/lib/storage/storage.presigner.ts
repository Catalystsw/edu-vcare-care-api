import {v4 as uuidv4} from 'uuid';
import type {
  PresignDownloadInput,
  PresignUploadInput,
  PresignUploadResult,
  StorageConfig,
} from './types';

// Reusable object-storage presigner (ADR 0006; spec §6). The service owns key namespacing —
// the client never supplies a key. Consumed by `doctors` (verification documents) now and by
// `record_attachments` later, so it lives in lib/ behind the STORAGE_PRESIGNER DI token.
export interface StoragePresigner {
  // Mint a short-lived presigned PUT and return the object key to persist.
  presignUpload(input: PresignUploadInput): Promise<PresignUploadResult>;
  // Mint a short-lived presigned GET for an authorized viewer (computed per request, never stored).
  presignDownload(input: PresignDownloadInput): Promise<string>;
  // Build a caller-namespaced key: `<prefix>/<ownerPublicId>/<uuidv4>.<ext>`.
  buildKey(prefix: string, ownerPublicId: string, ext: string): string;
}

// Local/stub signer acceptable for the Phase-1 course build (spec §6) — the INTERFACE matches
// ADR 0006, so swapping in a real S3 signer later is a drop-in. Deterministic URL shape mirrors
// an S3 presigned URL (query-string auth), so downstream code treats it identically.
//
// SECURITY: object keys and signed URLs are NEVER logged (CLAUDE.md §8, §15; ADR 0006). This
// class deliberately has no logger and produces no output.
export class LocalStoragePresigner implements StoragePresigner {
  constructor(private readonly config: StorageConfig) {}

  async presignUpload(input: PresignUploadInput): Promise<PresignUploadResult> {
    const ttl = input.expiresInSeconds ?? this.config.uploadUrlTtlSeconds;
    const uploadUrl = this.sign(input.key, ttl, 'PUT', input.contentType);
    return {uploadUrl, key: input.key};
  }

  async presignDownload(input: PresignDownloadInput): Promise<string> {
    const ttl = input.expiresInSeconds ?? this.config.downloadUrlTtlSeconds;
    return this.sign(input.key, ttl, 'GET');
  }

  buildKey(prefix: string, ownerPublicId: string, ext: string): string {
    return `${prefix}/${ownerPublicId}/${uuidv4()}.${ext}`;
  }

  // Compose an S3-shaped presigned URL. A real signer would HMAC-sign the canonical request; the
  // stub emits a stable, expiring, method-bound URL sufficient for the course build.
  private sign(key: string, ttlSeconds: number, method: 'GET' | 'PUT', contentType?: string): string {
    const base = this.config.endpoint
      ? `${this.config.endpoint.replace(/\/+$/, '')}/${this.config.bucket}`
      : `https://${this.config.bucket}.s3.${this.config.region}.amazonaws.com`;
    const params = new URLSearchParams({
      'X-Amz-Method': method,
      'X-Amz-Expires': String(ttlSeconds),
      'X-Amz-Signature': 'local-stub',
    });
    if (contentType) params.set('Content-Type', contentType);
    return `${base}/${encodeURI(key)}?${params.toString()}`;
  }
}
