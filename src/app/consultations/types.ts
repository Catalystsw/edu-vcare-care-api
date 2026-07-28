// Module type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/repo/routes).
import type {PaginationMeta} from '../../lib/types/types';
import type {Consultation} from './entity/consultation.entity';
import type {ConsultationStatus, ListRole} from './enums';

// A cursor-paginated result (shared shape via lib PaginationMeta).
export interface Page<T> {
  data: T[];
  meta: PaginationMeta;
}

// The acting principal, resolved server-side from the verified JWT (never from client input).
export interface ConsultationCaller {
  userId: number;
  role: string;
  status: string;
}

// How the acting user relates to a specific consultation — all resolved server-side. Drives the
// 404-on-non-participant rule and the per-action role guards (spec §3.4, §4.4).
export interface Participation {
  isPatient: boolean; // caller owns the row's patient_id
  isDoctor: boolean; // caller owns the row's doctor_id (the assigned doctor)
  isAdmin: boolean; // role === 'admin'
}

// A single-consultation service result. `revealMeetingUrl` tells the DTO whether to surface the
// stored meeting_url (only inside the session window — spec §3.3, §4.2 rule 12).
export interface ConsultationView {
  consultation: Consultation;
  revealMeetingUrl: boolean;
}

// ---- Repository row shape (snake_case). BIGSERIAL/BIGINT arrive from pg as strings; `toEntity`
// narrows them to numbers. TIMESTAMPTZ arrive as Date. ----
export interface ConsultationRow {
  id: string | number;
  public_id: string;
  doctor_id: string | number;
  patient_id: string | number;
  type_id: string | number;
  starts_at: Date;
  ends_at: Date;
  duration_minutes: number;
  price_amount: number;
  currency: string;
  status: string;
  complaint_text: string | null;
  patient_timezone: string;
  meeting_url: string | null;
  joined_at: Date | null;
  cancel_reason: string | null;
  cancelled_by: string | number | null;
  created_at: Date;
  updated_at: Date;
  // Joined public UUIDs — present on SELECT reads (joins), absent on INSERT ... RETURNING.
  doctor_public_id?: string;
  patient_public_id?: string;
  type_public_id?: string;
  doctor_user_id?: string | number;
  patient_user_id?: string | number;
}

// ---- Repository inputs ----

// The full, service-computed row inserted at booking (all snapshots already resolved).
export interface InsertConsultationInput {
  doctorId: number;
  patientId: number;
  typeId: number;
  startsAt: Date;
  endsAt: Date;
  durationMinutes: number;
  priceAmount: number;
  currency: string;
  status: string;
  complaintText: string | null;
  patientTimezone: string;
}

// A partial, service-built patch for a lifecycle write. Snapshot columns are ABSENT here by
// construction, so they can never be mutated (spec §4.4 rule 24). Keys are camelCase; the repo
// maps to snake_case.
export interface UpdateConsultationInput {
  status?: string;
  startsAt?: Date;
  endsAt?: Date;
  meetingUrl?: string;
  joinedAt?: Date;
  cancelReason?: string;
  cancelledBy?: number;
}

// An inclusive-from / exclusive-to instant window for the doctor availability / calendar reads.
export interface InstantWindow {
  from: Date;
  to: Date;
}

// Which participant column a list is scoped to, and the resolved id to filter on.
export interface ListScope {
  column: 'doctor_id' | 'patient_id';
  profileId: number;
  status?: string;
}

// Cursor + ordering for the paginated lists (spec §3.2). `sortBy` is validated against a
// per-endpoint allow-list before it reaches the repo.
export interface ConsultationPageParams {
  limit: number;
  cursor?: string;
  sortBy: 'created_at' | 'starts_at';
  sortOrder: 'asc' | 'desc';
}

// Opaque keyset cursor over (sortColumn, id) with the configured sortOrder.
export interface ConsultationCursor {
  value: string; // ISO-8601 timestamp of the sort column
  id: number;
}

// ---- Service inputs (built by the controller from the validated DTOs; treated read-only) ----

export interface CreateConsultationInput {
  doctorId: string; // doctor_profiles.public_id
  typeId: string; // consultation_types.public_id
  startsAt: string; // ISO-8601 UTC
  complaintText?: string | null;
}

export interface RescheduleInput {
  startsAt: string; // ISO-8601 UTC
}

export interface ListQueryInput {
  limit?: number;
  cursor?: string;
  status?: ConsultationStatus;
  role?: ListRole;
  sortBy?: 'created_at' | 'starts_at';
  sortOrder?: 'asc' | 'desc';
}

export interface CalendarQueryInput {
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
  limit?: number;
  cursor?: string;
}

// Doctor-tz wall-clock projection of a UTC instant, used by the working-hours guard.
export interface WallClock {
  date: string; // YYYY-MM-DD (doctor-tz calendar date)
  weekday: number; // 0 = Sunday .. 6 = Saturday
  minutes: number; // minutes since local midnight
}

// A doctor-tz availability block [start, end) in minutes-since-midnight.
export interface AvailabilityBlock {
  start: number;
  end: number;
}

export type {Consultation};
