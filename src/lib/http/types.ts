// lib/http type aliases (CLAUDE.md §6 — no inline interfaces in middleware/handler files).

// How the rate limiter derives the per-caller bucket. `ip` — public/unauthenticated reads keyed
// by client IP. `user` — authenticated writes keyed by the verified JWT subject (falls back to IP
// when, defensively, no user is present).
export type RateLimitKeyBy = 'ip' | 'user';

// A named limiter's window + ceiling. `windowMs` is the fixed-window length in milliseconds
// (build it with pkg/utils/time `toMs` — never inline ms math, CLAUDE.md §8); `max` requests are
// allowed per window per key; the next is rejected 429.
export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyBy: RateLimitKeyBy;
}
