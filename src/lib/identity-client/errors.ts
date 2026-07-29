// Module-local AppError instances for the Identity client (CLAUDE.md §5.9/§15).
// The `code` is the stable wire name in the platform error envelope. hydrateUsers
// (Case 2) NEVER surfaces these — it degrades and logs; setUserStatus (Case 1/3)
// throws them so the caller shapes its HTTP response.
import {AppError} from '../error/AppError';

// Case 1 (active|rejected) status update failed after its retry budget.
// Propagated by approve/reject → 502 UpstreamError (Care contract).
export const IdentityStatusUpdateFailedError = new AppError('IdentityStatusUpdateFailed', 502);

// Case 3 (suspended) status update failed after its larger retry budget.
// Alerted before it is thrown; the suspend handler catches it, has already
// applied the local suspension, enqueues a durable retry, and returns 200.
export const IdentitySuspensionFailedError = new AppError('IdentitySuspensionFailed', 502);

// The client-credentials exchange returned a non-2xx / malformed body.
export const IdentityTokenExchangeFailedError = new AppError('IdentityTokenExchangeFailed', 502);

// Identity could not be reached at all (network/timeout) after retries.
// Surfaced only on the setUserStatus path; the hydrate path degrades instead.
export const IdentityUnreachableError = new AppError('IdentityUnreachable', 503);
