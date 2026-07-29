import jwt from 'jsonwebtoken';

// Mint a user access token for tests, signed with the throwaway private key set by
// tests/setup.ts (its matching public key is in JWT_ACCESS_PUBLIC_KEY, so `authenticate`
// verifies it). Shape mirrors Identity's real access token: sub=String(userId),
// user_id=<numeric internal id>, role, status.
export function signTestToken(claims: {userId: number; role?: string; status?: string}): string {
  const privateKey = process.env.TEST_JWT_PRIVATE_KEY;
  if (!privateKey) {
    throw new Error('TEST_JWT_PRIVATE_KEY not set — tests/setup.ts must run before signing test tokens');
  }
  return jwt.sign(
    {user_id: claims.userId, role: claims.role ?? 'patient', status: claims.status ?? 'active'},
    privateKey,
    {algorithm: 'RS256', subject: String(claims.userId), expiresIn: '15m'},
  );
}

// Convenience: the Cookie header value carrying the access token.
export const testAuthCookie = (token: string): string => `access_token=${token}`;
