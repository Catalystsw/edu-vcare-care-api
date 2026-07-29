import type {NextFunction, Request, Response} from 'express';
import {Router} from 'express';
import {authenticate} from '../../lib/auth/authenticate';
import {container} from '../../lib/di/container';
import {idempotency} from '../../lib/idempotency/idempotency';
import {PATIENT_TOKENS} from './tokens';
import type {PatientController} from './controller/patient.controller';

// Patient routes (spec §3). Mounted at /patients in src/routes.ts by the reconciler. Every route
// is authenticated (deny-by-default); ownership is resolved server-side in the service, never
// from client input.
//
// The controller is resolved LAZILY per request (matching help/doctors) so importing this module
// never has to precede `registerPatients(container)` in the boot sequence — tsyringe returns the
// same singleton each call, so per-request resolution is free.
export const patientsRoutes = Router();

function resolveController(): PatientController {
  return container.resolve<PatientController>(PATIENT_TOKENS.PatientController);
}

// GET /patients/me — own profile (404 before first upsert).
patientsRoutes.get('/me', authenticate, (req: Request, res: Response, next: NextFunction) =>
  resolveController().getMe(req, res, next),
);
// PATCH /patients/me — lazy upsert; idempotency non-strict (header optional, spec §3).
patientsRoutes.patch('/me', authenticate, idempotency(), (req: Request, res: Response, next: NextFunction) =>
  resolveController().updateMe(req, res, next),
);
// GET /patients/{id} — self or a doctor who consulted this patient (cross-owner → 404).
patientsRoutes.get('/:id', authenticate, (req: Request, res: Response, next: NextFunction) =>
  resolveController().getById(req, res, next),
);
// GET /patients/{id}/records — access checked here; listing delegated to RECORDS_PORT (US5).
patientsRoutes.get('/:id/records', authenticate, (req: Request, res: Response, next: NextFunction) =>
  resolveController().getRecords(req, res, next),
);
