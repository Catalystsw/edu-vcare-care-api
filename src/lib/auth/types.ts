import type {JwtPayload} from 'jsonwebtoken';

// Claims Care reads from Identity's RS256 access token. `sub` (or `userId`)
// is the public uuid; `role` and `status` drive local authorization so Care
// never calls Identity per request (CLAUDE.md §14).
export interface AccessTokenClaims extends JwtPayload {
  sub?: string;
  userId?: string;
  role?: string;
  status?: string;
}
