import {Router} from 'express';
import {healthRouter} from './app/health/health.routes';

// Root API router, mounted at /api in app.ts. Module routers are added here
// as bounded contexts land (doctors, specialties, schedules, consultations,
// records, patients, help, audit) — see CLAUDE.md §3.
export const routes = Router();

routes.use('/health', healthRouter);

// routes.use('/doctors', doctorRouter);
// routes.use('/consultations', consultationRouter);
// routes.use('/internal', internalRouter);   // service-token only (§14)
