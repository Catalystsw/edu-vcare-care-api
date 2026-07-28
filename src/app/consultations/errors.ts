import {AppError} from '../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9, §15; spec §5). The `code` is the wire-level error
// name in the platform envelope; the status is fixed here.

// Overlap on book/reschedule — SQLSTATE 23P01 from excl_consultations_no_overlap. The DB, not the
// app, is the arbiter of non-overlap (spec §4.1 rule 1).
export const SlotUnavailableError = new AppError(
  'SlotUnavailable',
  409,
  'That time slot is no longer available',
);

// Booking a doctor who is not verified + accepting + non-deleted (spec §4.1 rule 2). Also covers
// an unknown/soft-deleted doctor public_id (indistinguishable from ineligible to the caller).
export const DoctorNotEligibleError = new AppError(
  'DoctorNotEligible',
  403,
  'This doctor is not currently accepting bookings',
);

// The acting patient's JWT status is not verified/active (spec §4.1 rule 3). Read from the
// verified token, never re-checked over the network.
export const EmailNotVerifiedError = new AppError(
  'EmailNotVerified',
  403,
  'Your email must be verified before booking',
);

// Booking/reschedule in the past, beyond the horizon, or outside the doctor's working hours
// (spec §4.1 rules 4 & 5).
export const RuleViolationError = new AppError(
  'RuleViolation',
  422,
  'The requested time is in the past, beyond the booking horizon, or outside the doctor\'s working hours',
);

// Booking when the patient profile has no timezone and none can be seeded (spec §4.1 rule 7).
export const PatientTimezoneRequiredError = new AppError(
  'PatientTimezoneRequired',
  422,
  'A patient timezone is required before booking; set your profile timezone first',
);

// `typeId` unknown / not this doctor's / deleted — a booking precondition (spec §5).
export const ConsultationTypeNotFoundError = new AppError(
  'ConsultationTypeNotFound',
  422,
  'The selected consultation type does not exist for this doctor',
);

// A lifecycle PATCH not legal for the current state, incl. terminal immutability (spec §4.2
// rules 10 & 11).
export const InvalidTransitionError = new AppError(
  'InvalidTransition',
  422,
  'That action is not allowed from the consultation\'s current state',
);

// Patient cancel/reschedule inside the policy window (spec §4.3 rule 19).
export const OutsidePolicyWindowError = new AppError(
  'OutsidePolicyWindow',
  422,
  'This change is not allowed this close to the appointment',
);

// `join` outside the session window [starts_at − lead, ends_at) (spec §4.2 rule 12).
export const OutsideSessionWindowError = new AppError(
  'OutsideSessionWindow',
  422,
  'The session is not open to join yet',
);

// `no-show` before starts_at + grace (spec §4.2 rule 15).
export const NoShowTooEarlyError = new AppError(
  'NoShowTooEarly',
  422,
  'It is too early to mark this consultation as a no-show',
);

// Unknown id OR the caller is not a participant (cross-owner → 404, never 403; spec §3.4, §5).
export const ConsultationNotFoundError = new AppError(
  'ConsultationNotFound',
  404,
  'Consultation not found',
);

// The caller IS a participant but lacks the specific role for this action (e.g. the patient
// calling start/meeting-link, or a non-doctor hitting /waiting-room). 403, not 404 (spec §3.4).
export const ForbiddenError = new AppError(
  'Forbidden',
  403,
  'You are not allowed to perform this action',
);

// Malformed opaque pagination cursor (spec §5 — BadRequest).
export const InvalidCursorError = new AppError('BadRequest', 400, 'Invalid pagination cursor');

// Bad list/calendar query (unsupported sortBy, or to <= from / range too wide) (spec §3.2).
export const InvalidQueryError = new AppError('BadRequest', 400, 'Invalid query parameters');
