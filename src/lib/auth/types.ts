import type {JwtPayload} from 'jsonwebtoken';

// Claims Care reads from Identity's RS256 access token. Identity signs
// `sub` = String(internal id) and `user_id` = <numeric internal id> (Identity
// decision #1 — NOT a uuid); `role`/`status` drive local authorization so Care
// never calls Identity per request (CLAUDE.md §14).
export interface AccessTokenClaims extends JwtPayload {
  sub?: string;
  user_id?: number;
  role?: string;
  status?: string;
}
