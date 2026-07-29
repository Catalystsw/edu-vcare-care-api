import {AppError} from '../../lib/error/AppError';

// Stable AppError instances (CLAUDE.md §5.9, §15; spec §5). The `code` is the wire-level error
// name in the platform envelope; the status is fixed here.

// A REQUIRED Identity call (Case 1 approve/reject setUserStatus) failed after its retry budget.
// Care state is rolled back and the action is retriable/idempotent (spec §4 rules 2–3). Wraps the
// IdentityClient AppError (IdentityStatusUpdateFailed/IdentityUnreachable/…) into one stable code.
export const UpstreamIdentityError = new AppError(
  'UpstreamIdentityError',
  502,
  'The identity service could not be reached to complete this action',
);

// Approve/reject from a non-reviewable source state (e.g. approving a suspended/rejected profile).
// The same-decision terminal case (re-approving a verified profile) is NOT this error — it is an
// idempotent 200 (spec §4 rule 4).
export const InvalidApplicationStateError = new AppError(
  'InvalidApplicationState',
  409,
  'The application is not in a state that allows this transition',
);

// No live doctor_profiles row for the {id} public_id (also the cross-owner/absent-resource case).
export const ApplicationNotFoundError = new AppError(
  'ApplicationNotFound',
  404,
  'No application exists for this id',
);
