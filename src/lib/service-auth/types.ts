import type {JwtPayload} from 'jsonwebtoken';

// Claims Care reads from an Identity-minted SERVICE token (the callee half of the S2S trust
// model — CLAUDE.md §14). Distinct from `AccessTokenClaims` (a USER token): a service token
// carries the `type:'service'` marker and a scope, and NEVER carries `role`/`status`. The exact
// claim names/values are OWNED BY Identity (internal spec §8 open-question #2); the guard enforces
// `type:'service'` and captures scope/client for audit.
export interface ServiceTokenClaims extends JwtPayload {
  type?: string; // MUST equal 'service' — presence is what distinguishes a service from a user token
  client_id?: string; // issuing service client id (claim name owned by Identity)
  scope?: string; // space-delimited scopes (shape owned by Identity)
}

// The verified service caller attached to the request for logging/audit. This is NEVER an
// end-user identity — /internal/* has no end user (internal spec §6.1).
export interface ServiceCaller {
  clientId: string;
  scopes: string[];
}

// Augment Express's Request with the verified service caller. Kept here (not in
// lib/types/express.d.ts) so the service-auth module owns its own request contract while the repo
// is built in parallel — declare-global blocks merge across files.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      // Populated by `requireServiceToken` from the verified service-token claims.
      serviceCaller?: ServiceCaller;
    }
  }
}

export {};
