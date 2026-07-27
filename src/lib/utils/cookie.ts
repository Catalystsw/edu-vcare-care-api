import type {CookieOptions, Response} from 'express';
import {env} from '../config/env';
import {toMs} from '../../pkg/utils/time';

const ACCESS_COOKIE = 'access_token';

// Base cookie options for auth cookies. Care does not issue tokens, but it
// sets/clears the access-token cookie carrying Identity's JWT. httpOnly always;
// Secure + Domain from env; never inline ms math (CLAUDE.md §8).
function baseOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.cookie.secure,
    sameSite: 'lax',
    domain: env.cookie.domain,
    path: '/',
  };
}

export function setAccessCookie(res: Response, accessToken: string): void {
  res.cookie(ACCESS_COOKIE, accessToken, {
    ...baseOptions(),
    maxAge: toMs(1, 'h'),
  });
}

export function clearAccessCookie(res: Response): void {
  res.clearCookie(ACCESS_COOKIE, baseOptions());
}
