import {AppError} from '../error/AppError';

// Stable AppError instance for the S2S guard (CLAUDE.md §15; internal spec §5). The single 401 is
// deliberately NON-REVEALING: it never distinguishes "no token" from "user token" from "expired"
// from "bad signature" to a caller, to avoid leaking why a request was refused.
export const InvalidServiceTokenError = new AppError(
  'InvalidServiceToken',
  401,
  'Invalid service token',
);
