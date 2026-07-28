import {AppError} from '../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9, §15). The `code` is the wire-level error name.

// The target public_id is unknown, soft-deleted, or (on the public reads) unpublished.
// A published/existence check that fails is INDISTINGUISHABLE from "does not exist" so the
// public surface never leaks the existence of a draft (spec §4.1, §4.7, §5).
export const HelpArticleNotFoundError = new AppError('HelpArticleNotFound', 404, 'Help article not found');
