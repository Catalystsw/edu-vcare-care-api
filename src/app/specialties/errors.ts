import {AppError} from '../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9, §15). The `code` is the wire-level error name and
// matches the shared envelope `{ success:false, error:{ code, message, correlationId } }`.

// PATCH target public_id does not exist (spec §5).
export const SpecialtyNotFoundError = new AppError('SpecialtyNotFound', 404, 'Specialty not found');

// Create with a slug already in the catalog — surfaced from the pg unique-violation (23505) on
// uq_specialties_slug (spec §4 rule 1, §5). The DB is the arbiter of the concurrent-insert race.
export const SpecialtySlugTakenError = new AppError('SpecialtySlugTaken', 409, 'Specialty slug already taken');
