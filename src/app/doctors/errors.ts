import {AppError} from '../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9, §15; spec §5). The `code` is the wire-level error
// name in the platform envelope; the status is fixed here.

// Apply when the caller already owns a non-deleted profile (advisory check + the DB
// uq_doctor_profiles_user_id unique-violation, both mapped here — never a 500). Spec §4.1.
export const DoctorProfileExistsError = new AppError(
  'DoctorProfileExists',
  409,
  'A doctor profile already exists for this account',
);

// Any /doctors/me* route when the caller owns no profile. Cross-owner access is structurally
// impossible in this half (no :id param), so this is the only ownership failure. Spec §4.3.
export const DoctorProfileNotFoundError = new AppError(
  'DoctorProfileNotFound',
  404,
  'No doctor profile exists for this account',
);

// upload-url `fileType` not in the MIME allow-list (application/pdf, image/png, image/jpeg).
export const InvalidFileTypeError = new AppError(
  'InvalidFileType',
  400,
  'Unsupported file type',
);

// documents `fileUrl` key not in the caller's namespace (spec §4.7) — prevents a doctor from
// recording another doctor's or an arbitrary key.
export const InvalidStorageKeyError = new AppError(
  'InvalidStorageKey',
  400,
  'Storage key does not belong to this account',
);

// `timezone` is not a valid IANA zone (spec §4.8) — it is authoritative for later schedule math.
export const InvalidTimezoneError = new AppError('InvalidTimezone', 400, 'Invalid IANA timezone');

// Malformed opaque cursor on the US2/US3 list surface (spec §5 — BadRequest).
export const InvalidCursorError = new AppError('BadRequest', 400, 'Invalid pagination cursor');
