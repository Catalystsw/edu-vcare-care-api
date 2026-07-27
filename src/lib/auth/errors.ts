import {AppError} from '../error/AppError';

// Stable auth errors (CLAUDE.md §5.9, §15). Names double as the envelope `code`.
export const NotAuthenticatedError = new AppError('NotAuthenticated', 401, 'Authentication required');
export const InvalidTokenError = new AppError('InvalidToken', 401, 'Invalid or expired token');
export const ForbiddenError = new AppError('Forbidden', 403, 'Insufficient permissions');
