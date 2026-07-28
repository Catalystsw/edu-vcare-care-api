// Module type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/repo).
import type {PaginationMeta} from '../../lib/types/types';

// The server-side sortBy allow-list (spec §4 rule 6, decision #6). Both columns are
// index-backed (idx_specialties_created_at, idx_specialties_name). A sortBy outside this list
// is rejected 400 at the DTO layer — the column is NEVER interpolated from raw client input.
export const SPECIALTY_SORTABLE = ['created_at', 'name'] as const;
export type SpecialtySortBy = (typeof SPECIALTY_SORTABLE)[number];

export type SortOrder = 'asc' | 'desc';

// Fields the writer supplies on create (post-DTO). `description` is resolved to null in the
// service before it reaches the repository (the column is nullable, no default).
export interface NewSpecialty {
  name: string;
  slug: string;
  description: string | null;
}

// Partial update patch (spec §3.3). `slug` is intentionally ABSENT — it is immutable after
// create (spec §4 rule 2). Only defined fields are written; `updated_at` is bumped by the repo.
export interface SpecialtyPatch {
  name?: string;
  description?: string | null;
}

// Keyset page request for the public catalog list. `sortBy` is one of SPECIALTY_SORTABLE.
export interface SpecialtyPageParams {
  limit: number;
  cursor?: string;
  sortBy: SpecialtySortBy;
  sortOrder: SortOrder;
}

// The list query as it arrives from the controller (post-DTO). All fields optional; the
// service supplies defaults (limit 20, sortBy created_at, sortOrder desc).
export interface SpecialtyListQuery {
  cursor?: string;
  limit?: number;
  sortBy?: SpecialtySortBy;
  sortOrder?: SortOrder;
}

// Opaque keyset cursor over (sortColumn, id) in the requested order. `v` is the sort-column
// value of the last row on the page (ISO string for created_at, the name for name).
export interface SpecialtyCursor {
  v: string;
  id: number;
}

// A cursor-paginated result (shared shape via lib PaginationMeta).
export interface Page<T> {
  data: T[];
  meta: PaginationMeta;
}

// Raw `specialties` row (snake_case) as returned by the repository SELECT. BIGSERIAL arrives
// from pg as a string; `toEntity` narrows it to a number.
export interface SpecialtyRow {
  id: string | number;
  public_id: string;
  name: string;
  slug: string;
  description: string | null;
  created_at: Date;
  updated_at: Date;
}

// One row destined for the `doctor_specialties` join (the doctors module's write path, spec
// §1). `isPrimary` is set explicitly per row — the column has no DB default and the
// one-primary invariant is enforced by uq_doctor_specialties_one_primary.
export interface DoctorSpecialtyLink {
  doctorId: number;
  specialtyId: number;
  isPrimary: boolean;
}
