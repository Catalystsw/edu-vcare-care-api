import {AppError} from '../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9, §15; spec §5). The `code` is the wire-level error
// name in the platform envelope; the status is fixed here.

// Any /doctors/me/* schedule route when the caller owns no doctor profile. Ownership is resolved
// server-side from the JWT user_id via DoctorsService (spec §4 rule 1).
export const DoctorProfileNotFoundError = new AppError(
  'DoctorProfileNotFound',
  404,
  'No doctor profile exists for this account',
);

// Weekday out of [0,6], endTime <= startTime, or overlapping blocks on the same weekday within a
// PUT (spec §4 rules 2 & 3). Also the map target for the DB weekday/time-order CHECKs.
export const InvalidWorkingHoursError = new AppError(
  'InvalidWorkingHours',
  400,
  'Invalid working hours: weekday must be 0-6, endTime after startTime, and blocks on a weekday must not overlap',
);

// Exception shape violation — custom_hours missing/mis-ordered times, or day_off with times
// (spec §4 rule 4). Also the map target for chk_schedule_exceptions_shape.
export const InvalidScheduleExceptionError = new AppError(
  'InvalidScheduleException',
  400,
  'Invalid schedule exception: custom_hours requires ordered start/end times; day_off requires neither',
);

// DELETE /exceptions/{id} for a missing or non-owned row (spec §4 rule 7) — 404, never 403.
export const ScheduleExceptionNotFoundError = new AppError(
  'ScheduleExceptionNotFound',
  404,
  'Schedule exception not found',
);

// PATCH /consultation-types/{id} for a missing or non-owned row (spec §4 rule 8) — 404, never 403.
export const ConsultationTypeNotFoundError = new AppError(
  'ConsultationTypeNotFound',
  404,
  'Consultation type not found',
);

// Malformed opaque cursor on the exceptions list surface (spec §5 — BadRequest).
export const InvalidCursorError = new AppError('BadRequest', 400, 'Invalid pagination cursor');
