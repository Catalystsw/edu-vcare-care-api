import {AppError} from '../../lib/error/AppError';

// Stable AppError instances for the discovery slice (CLAUDE.md §5.9, §15; spec §5). `code` is the
// instance name; the envelope is {success:false, error:{code, message, correlationId}}. Wording is
// stable — never reworded, so clients can key on `code`.

// Detail/slots `:id` resolves to no ELIGIBLE doctor (non-existent, or not verified / not accepting
// / soft-deleted). A sensitive/cross-owner miss returns 404, never 403 (CLAUDE.md §15; spec §4.1).
export const DoctorNotFoundError = new AppError('DoctorNotFound', 404, 'Doctor not found');

// Slots `typeId` is unknown or does not belong to the addressed doctor (spec §3.3, §4.4 rule 18).
export const ConsultationTypeNotFoundError = new AppError(
  'ConsultationTypeNotFound',
  404,
  'Consultation type not found',
);

// Slots window is empty/inverted (`to <= from`) or wider than the 14-day budget (spec §3.3,
// §4.4 rule 17) — protects the two-week < 300 ms slot budget.
export const InvalidSlotWindowError = new AppError(
  'InvalidSlotWindow',
  400,
  'Invalid slot window: `to` must be after `from` and the window at most 14 days',
);

// Search `sortBy` outside the allow-list (created_at | consultation_fee | years_experience). The
// validated value maps to a fixed indexed column identifier and never reaches SQL as free text
// (spec §4.3 rule 7, PRD #6).
export const InvalidSortFieldError = new AppError(
  'InvalidSortField',
  400,
  'sortBy must be one of: created_at, consultation_fee, years_experience',
);
