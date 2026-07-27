// Types for the Identity service-to-service client (CLAUDE.md §14).

// Cached service token + its absolute expiry (Unix seconds).
export interface CachedServiceToken {
  token: string;
  expiresAtSec: number;
}

// Shape returned by Identity's client-credentials token endpoint. Parsing is
// tolerant of either `access_token`/`expires_in` (OAuth-style) or
// `token`/`expiresIn`.
export interface ServiceTokenResponse {
  access_token?: string;
  token?: string;
  expires_in?: number;
  expiresIn?: number;
}

// Options for a single internal call.
export interface IdentityRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
  correlationId?: string;
  // Whether a non-2xx / network failure should be retried (transient). The
  // caller encodes the case-specific policy (CLAUDE.md §14).
  retries?: number;
}
