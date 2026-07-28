// Module type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/repo files).
import type {PaginationMeta} from '../../lib/types/types';
import type {ConsultationType} from './entity/consultation-type.entity';
import type {ScheduleException} from './entity/schedule-exception.entity';

// A cursor-paginated result (shared shape via lib PaginationMeta) — only the exceptions list is
// paginated (spec §3, contract-driven).
export interface Page<T> {
  data: T[];
  meta: PaginationMeta;
}

// ---- Repository row shapes (snake_case). BIGSERIAL/BIGINT arrive from pg as strings; the
// repository `toEntity` narrows them to numbers. TIME/DATE arrive as strings. ----

export interface WorkingHourRow {
  id: string | number;
  public_id: string;
  doctor_id: string | number;
  weekday: number;
  start_time: string;
  end_time: string;
  created_at: Date;
  updated_at: Date;
}

export interface ScheduleExceptionRow {
  id: string | number;
  public_id: string;
  doctor_id: string | number;
  date: string | Date;
  type: string;
  start_time: string | null;
  end_time: string | null;
  reason: string | null;
  created_at: Date;
}

export interface ConsultationTypeRow {
  id: string | number;
  public_id: string;
  doctor_id: string | number;
  name: string;
  duration_minutes: number;
  price: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

// ---- Repository inputs ----

// One weekly block the service hands the repository during a full replace (spec §4 rule 5).
export interface WorkingHourInput {
  weekday: number;
  startTime: string;
  endTime: string;
}

// Service-validated new exception (shape already enforced — spec §4 rule 4).
export interface CreateScheduleExceptionInput {
  doctorId: number;
  date: string;
  type: string;
  startTime: string | null;
  endTime: string | null;
  reason: string | null;
}

// Service-validated new consultation type.
export interface CreateConsultationTypeInput {
  doctorId: number;
  name: string;
  durationMinutes: number;
  price: number;
}

// Partial, service-validated patch for PATCH /consultation-types/{id}.
export interface UpdateConsultationTypeInput {
  name?: string;
  durationMinutes?: number;
  price?: number;
}

// Inclusive-from / exclusive-to window for the exceptions read; both optional.
export interface ExceptionWindow {
  from?: string;
  to?: string;
}

export interface ScheduleExceptionPageParams {
  limit: number;
  cursor?: string;
}

// Keyset cursor over the fixed (date DESC, created_at DESC, id DESC) ordering of the list.
export interface ScheduleExceptionCursor {
  date: string;
  createdAt: string; // ISO-8601
  id: number;
}

// Re-exported for the service signatures the slot half (US3) consumes.
export type {ConsultationType, ScheduleException};
