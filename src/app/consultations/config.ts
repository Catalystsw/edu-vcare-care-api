// Booking / lifecycle time-window policy (spec §6). These are NON-secret, safe-defaulted knobs.
//
// NOTE (deferred-wiring): the spec designates these as env vars (BOOKING_HORIZON_DAYS,
// SESSION_WINDOW_LEAD_MINUTES, NO_SHOW_GRACE_MINUTES, POLICY_WINDOW_HOURS). They live here as
// module constants only because this module may not edit lib/config/env.ts during the parallel
// build; the WIRING MANIFEST records the follow-up to promote them into the zod env schema.
// All window arithmetic goes through pkg/utils/time (DST-safe) — never inline ms/offset math.
export const BOOKING_HORIZON_DAYS = 60;
export const SESSION_WINDOW_LEAD_MINUTES = 10;
export const NO_SHOW_GRACE_MINUTES = 15;
export const POLICY_WINDOW_HOURS = 2;

// Guard rail for the /calendar range (spec §3.2) — reject an unbounded span.
export const CALENDAR_MAX_RANGE_DAYS = 62;

// Pagination defaults (CLAUDE.md §9).
export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;
