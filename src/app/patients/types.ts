// Module type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/repo/routes).
import type {PaginationMeta} from '../../lib/types/types';

// ── Cross-module seams (ports) ────────────────────────────────────────────────────────────
// `patients` never queries the `consultations` or `records` tables directly (CLAUDE.md §3 —
// cross-module via services). Both are narrow ports: patients depends on the token, the owning
// module BINDS the implementation, and unit tests inject a stub.

// Consulted-patient relationship probe (spec §7). BOUND BY THE `consultations` MODULE (US4).
// `hasRelationship` is TRUE iff the doctor has >= 1 consultation with the patient in one of
// `statuses`. `doctorId` is the acting doctor's Identity `user_id` (from the verified JWT);
// the US4 implementation resolves `doctor_profiles.id` internally (join on user_id) so patients
// needs no dependency on the `doctors` module. `patientId` is the target `patient_profiles.id`.
export interface ConsultationRelationshipPort {
  hasRelationship(doctorId: number, patientId: number, statuses: string[]): Promise<boolean>;
}

// Record listing seam (spec §3.4, §7). BOUND BY THE `records` MODULE (US5). `patients` runs the
// access check for GET /patients/{id}/records, then delegates the listing/DTO/audit-on-read to
// this port scoped to the resolved `patientId`. Until US5 binds it the route returns 501.
// `actorUserId` is the verified JWT subject (never client-supplied) — the `records` module records
// the mandatory clinical-access audit for this treating-physician history read (CLAUDE.md §13).
export interface RecordsListForPatientParams {
  patientId: number; // resolved target patient_profiles.id (never client-supplied)
  actorUserId: number; // verified JWT subject — audited as the accessor
  cursor?: string;
  limit: number;
}

export interface RecordsPage<T = unknown> {
  data: T[];
  meta: PaginationMeta;
}

export interface RecordsPort {
  listForPatient(params: RecordsListForPatientParams): Promise<RecordsPage>;
}

// ── Service inputs / internal shapes ──────────────────────────────────────────────────────

// The acting principal, resolved server-side from the verified JWT (never from client input).
export interface PatientCaller {
  userId: number;
  role: string;
}

// Normalized upsert input the controller builds from the validated DTO plus a non-authoritative
// `jwtTimezone` fallback read from the verified token (used only on the create branch — spec §4
// rule 2). Fields left `undefined` are not touched on update.
export interface PatientUpsertInput {
  dateOfBirth?: string | null;
  gender?: string | null;
  bloodType?: string | null;
  allergies?: string | null;
  chronicConditions?: string | null;
  timezone?: string;
  jwtTimezone?: string;
}

// The whitelisted column patch handed to the repository — ONLY profile columns, never
// user_id/public_id/id/timestamps (spec §4 rule 7). Keys are snake_case DB columns.
export interface PatientProfilePatch {
  date_of_birth?: string | null;
  gender?: string | null;
  blood_type?: string | null;
  allergies?: string | null;
  chronic_conditions?: string | null;
  timezone?: string;
}

// The full column set inserted on the create branch.
export interface PatientProfileInsert extends PatientProfilePatch {
  user_id: number;
  timezone: string;
}

// Raw `patient_profiles` row (snake_case) as returned by the repository SELECT. BIGSERIAL/BIGINT
// arrive from pg as strings; `toEntity` narrows them to numbers. DATE arrives as a string.
export interface PatientProfileRow {
  id: string | number;
  public_id: string;
  user_id: string | number;
  date_of_birth: string | null;
  gender: string | null;
  blood_type: string | null;
  allergies: string | null;
  chronic_conditions: string | null;
  timezone: string;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}
