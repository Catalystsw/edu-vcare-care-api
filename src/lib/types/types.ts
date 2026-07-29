// Shared lib-level type aliases (CLAUDE.md §6 — no inline interfaces in glue files).

export interface PaginationParams {
  cursor?: string;
  limit: number;
  sortBy: string;
  sortOrder: 'asc' | 'desc';
}

export interface FilterParams {
  field: string;
  operator: 'eq' | 'gt' | 'lt' | 'lte' | 'gte' | 'in' | 'like';
  value: string | string[];
}

export interface PaginationMeta {
  nextCursor: string | null;
  hasMore: boolean;
  count: number;
}

// Authenticated principal derived from the verified user JWT (see auth/authenticate.ts).
// `userId` is Identity's numeric internal id (Care keys doctor_profiles.user_id and the
// /internal surface on it) — resolved server-side, never from client input.
export interface AuthUser {
  userId: number;
  role: string;
  status: string;
}
