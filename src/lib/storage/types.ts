// Storage presigner type aliases (CLAUDE.md §6 — no inline interfaces in the signer/glue).
// Mirrors ADR 0006: Care stores only the object KEY; files move client<->storage directly via
// short-lived presigned URLs, and keys/URLs are never logged.

// Input to mint a presigned PUT for a direct client upload.
export interface PresignUploadInput {
  key: string; // caller-namespaced object key (built server-side, never client-supplied)
  contentType: string; // MIME type; binds the presigned PUT
  expiresInSeconds?: number; // optional override of the configured upload TTL
}

// Result of a presign-upload: the URL to PUT to, plus the key to persist.
export interface PresignUploadResult {
  uploadUrl: string;
  key: string;
}

// Input to mint a presigned GET for an authorized viewer.
export interface PresignDownloadInput {
  key: string;
  expiresInSeconds?: number; // optional override of the configured download TTL
}

// Config-driven presigner setup (built from env in the module register fn). Secrets are held
// only in memory here and never logged.
export interface StorageConfig {
  bucket: string;
  region: string;
  endpoint?: string; // optional local/stub S3-compatible endpoint
  uploadUrlTtlSeconds: number;
  downloadUrlTtlSeconds: number;
}
