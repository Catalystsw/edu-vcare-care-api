import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import {env} from './lib/config/env';
import {routes} from './routes';
import {internalRoutes} from './app/internal/routes';
import {correlationId} from './lib/correlation/correlationId';
import {errorHandler} from './lib/error/errorHandler';

// Build the Express app. Kept side-effect-free (no listen) so tests can mount
// it with supertest. Middleware order matters; errorHandler is mounted LAST.
export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({origin: env.cors.origins, credentials: true}));
  // Support bracketed filter query params (?filter[status][eq]=...).
  app.set('query parser', 'extended');
  app.use(express.json());
  app.use(cookieParser());
  app.use(correlationId);

  app.use('/api', routes);

  // Care's ONLY S2S surface — mounted OUTSIDE `/api` (§14): network-isolated, service-token only,
  // never reachable from the public internet. Each route enforces `requireServiceToken`.
  app.use('/internal', internalRoutes);

  // Terminal error middleware — must be registered after all routes.
  app.use(errorHandler);
  return app;
}
