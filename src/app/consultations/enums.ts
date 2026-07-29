// Consultations vocabulary (CLAUDE.md §5.8). String enum values match the DB CHECK constraint
// (`chk_consultations_status`) in the consultations migration verbatim. Append-only.

// Lifecycle state of a consultation (spec §2, §4.2). `booked → waiting → in_progress → completed`
// is the happy path; `cancelled`/`no_show` are terminal. Persisted to consultations.status.
export enum ConsultationStatus {
  Booked = 'booked',
  Waiting = 'waiting',
  InProgress = 'in_progress',
  Completed = 'completed',
  Cancelled = 'cancelled',
  NoShow = 'no_show',
}

// The ACTIVE states — a booking in one of these HOLDS the doctor's time. This set MUST stay in
// lockstep with the partial WHERE predicate of `excl_consultations_no_overlap` (ADR 0002 ⚠️):
// the overlap constraint only guards these states, and only these block a new booking.
export const ACTIVE_STATUSES: readonly ConsultationStatus[] = [
  ConsultationStatus.Booked,
  ConsultationStatus.Waiting,
  ConsultationStatus.InProgress,
];

// The TERMINAL states — no further transition and no field mutation is legal (spec §4.2 rule 11).
export const TERMINAL_STATUSES: readonly ConsultationStatus[] = [
  ConsultationStatus.Completed,
  ConsultationStatus.Cancelled,
  ConsultationStatus.NoShow,
];

export function isActiveStatus(status: string): boolean {
  return (ACTIVE_STATUSES as readonly string[]).includes(status);
}

export function isTerminalStatus(status: string): boolean {
  return (TERMINAL_STATUSES as readonly string[]).includes(status);
}

// Which participant column a list is scoped to (spec §3.2 `role`). `patient` lists the caller's
// own bookings; `doctor` lists the caller-as-assigned-doctor's bookings.
export enum ListRole {
  Patient = 'patient',
  Doctor = 'doctor',
}
