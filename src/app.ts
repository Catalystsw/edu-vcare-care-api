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

  // Single trusted hop (the ALB): take the client IP from the right-most X-Forwarded-For entry
  // so IP-keyed rate limiting buckets per CLIENT, not per load balancer (docs/ai/spec.md §7.1.1).
  //
  // This is REQUIRED by `rateLimitStrict`, which fails CLOSED: with one shared ALB-shaped bucket an
  // AI_IP_RPM sized for a single client would 429 all legitimate traffic — a self-inflicted outage.
  // It also fixes a latent Phase-1 bug: `rateLimit('doctor-search', {keyBy:'ip'})` has been
  // collapsing every public caller into one `ratelimit:doctor-search:ip:<ALB-ip>` bucket, acting as
  // a crude GLOBAL cap instead of the per-client limit it was written to be (it fails open, so the
  // symptom was silent under-protection, never an outage). `req.ip` in log lines likewise becomes
  // the real client address.
  //
  // `1` is correct for exactly ONE trusted hop. If a second proxy/CDN is ever placed in front, this
  // value MUST be raised in the same commit as that infrastructure change — otherwise a client can
  // spoof X-Forwarded-For and evade IP bucketing entirely.
  app.set('trust proxy', 1);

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
