import {AppError} from '../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9, §15). The `code` is the wire-level error name.

// GET /patients/me before the first lazy upsert; GET /patients/{id}(/records) not found OR
// cross-owner. Cross-owner returns 404 (not 403) — the existence of a profile you may not see
// is itself sensitive (spec §4 rule 5, rbac-ownership-guard, CLAUDE.md §15).
export const PatientProfileNotFoundError = new AppError(
  'PatientProfileNotFound',
  404,
  'Patient profile not found',
);

// Create branch of PATCH /patients/me with no valid timezone (neither body nor JWT tz claim
// yields a valid IANA zone) — spec §4 rule 2.
export const TimezoneRequiredError = new AppError(
  'TimezoneRequired',
  400,
  'A valid IANA timezone is required to create a patient profile',
);

// `timezone` supplied but not a valid IANA zone (spec §4 rule 2).
export const InvalidTimezoneError = new AppError(
  'InvalidTimezone',
  400,
  'timezone must be a valid IANA time zone',
);

// `dateOfBirth` supplied but invalid or in the future (spec §4 rule 8).
export const InvalidDateOfBirthError = new AppError(
  'InvalidDateOfBirth',
  400,
  'dateOfBirth must be a valid date not in the future',
);

// GET /patients/{id}/records access passed, but the RECORDS_PORT (US5 `records` module) is not
// yet bound in the container — the record listing seam is not implemented (spec §3.4, §7).
export const RecordsListingNotImplementedError = new AppError(
  'RecordsListingNotImplemented',
  501,
  'Medical-record listing is not yet available',
);
