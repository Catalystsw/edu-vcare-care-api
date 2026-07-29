// Types for the Identity service-to-service client (CLAUDE.md §6 — no inline
// interface/type in the client; they all live here). The wire shapes are frozen
// by Identity's contract (contracts/openapi.yaml: ServiceTokenResponse, User,
// UserListResponse); the *Wire types mirror them, the domain types are what Care
// actually consumes.

// Account statuses Care may drive via setUserStatus.
export type IdentityUserStatus = 'active' | 'rejected' | 'suspended';

// The public shape Identity returns (subset of its User schema) that Care uses.
export interface IdentityUser {
  id: number;
  publicId: string;
  email: string;
  fullName: string;
  avatarUrl: string | null;
  role: 'patient' | 'doctor' | 'admin';
  status: 'pending' | 'active' | 'suspended' | 'rejected';
  timezone: string;
  locale: string;
}

// Cached service token + absolute expiry (Unix seconds) and granted scope.
export interface ServiceToken {
  accessToken: string;
  expiresAtSec: number; // computed from expires_in via pkg/utils/time
  scope: string;
}

export interface SetUserStatusOptions {
  reason?: string;
  correlationId?: string;
}

// Internal transport options; the caller does NOT decide retryability — the
// method picks the per-case budget (2 for hydrate/Case 1; 4 for Case 3).
export interface IdentityRequestOptions {
  method: 'GET' | 'POST' | 'PATCH';
  path: string;
  query?: Record<string, string>;
  body?: unknown;
  correlationId?: string;
  retries: number;
}

// --- Wire shapes (frozen by Identity's contracts/openapi.yaml) ---------------

// POST /internal/auth/token response (ServiceTokenResponse).
export interface ServiceTokenWireResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  scope?: string;
}

// Identity's public User (the camelCase subset Care reads off the wire).
export interface IdentityUserWire {
  id: number;
  publicId: string;
  email: string;
  fullName: string;
  avatarUrl: string | null;
  role: 'patient' | 'doctor' | 'admin';
  status: 'pending' | 'active' | 'suspended' | 'rejected';
  timezone: string;
  locale: string;
}

// GET /internal/users response (UserListResponse).
export interface UserListWireResponse {
  success: boolean;
  data: IdentityUserWire[];
}
