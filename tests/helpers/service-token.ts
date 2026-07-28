import jwt from 'jsonwebtoken';

// Mint a SERVICE token for tests, signed with the throwaway service private key set by
// tests/setup.ts (its matching public key is in SERVICE_JWT_PUBLIC_KEY, so `requireServiceToken`
// verifies it). Shape mirrors an Identity-minted service token: `type:'service'` marker (what the
// guard requires to reject user tokens), a `client_id` naming the calling service, and a
// space-delimited `scope`. RS256, short-lived. Presented in the `Authorization: Bearer` header
// (NEVER a cookie — that is the user-token channel).
export function signTestServiceToken(opts: {clientId?: string; scope?: string} = {}): string {
  const privateKey = process.env.TEST_SERVICE_JWT_PRIVATE_KEY;
  if (!privateKey) {
    throw new Error(
      'TEST_SERVICE_JWT_PRIVATE_KEY not set — tests/setup.ts must run before signing service tokens',
    );
  }
  return jwt.sign(
    {
      type: 'service',
      client_id: opts.clientId ?? 'identity-service',
      scope: opts.scope ?? 'care:doctors:read',
    },
    privateKey,
    {algorithm: 'RS256', expiresIn: '5m'},
  );
}

// Convenience: the Authorization header value carrying a service token.
export const serviceAuthHeader = (token: string): string => `Bearer ${token}`;
