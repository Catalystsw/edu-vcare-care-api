---
title: Care Service — Discovery & Search
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, search, discovery, performance, explanation]
related: [scheduling-and-slots, integration-and-resilience, data-model]
---

# Discovery & Search

How patients find doctors. This is a Tier-1 **hot path** with a hard budget (**< 400ms**, CLAUDE.md
§17), so eligibility, indexing, caching, and graceful degradation all matter here.

## 1. `GET /doctors` — filters & sort
| Filter | Backed by |
|---|---|
| specialty | `idx_doctor_specialties_specialty_id` (join) |
| language | GIN index on `doctor_profiles.languages` |
| price (fee range) | `doctor_profiles.consultation_fee` (INT minor units) |
| availability | derived — has bookable slots in the near horizon (see [scheduling-and-slots.md](./scheduling-and-slots.md)) |

Sort options (e.g. fee, experience, relevance) map to indexed columns; results are **cursor
paginated** (`cursor`, `limit` ≤ 100). Public search is **rate-limited** (§15, §17).

## 2. Eligibility filter (non-negotiable)
Only **`verification_status = 'verified'` + `active` + `is_accepting_patients = true` +
`deleted_at IS NULL`** doctors appear in search or accept bookings (§13.6). The filter is applied in
SQL (backed by `idx_doctor_profiles_verification_status`), not in application code, so an ineligible
doctor can never leak into a result page. A suspended doctor disappears from search immediately.

## 3. Profile hydration (borrowed identity data)
Search returns Care-owned data (headline, fee, specialties, languages, availability) plus the
doctor's **name**, which lives in Identity. Names are hydrated in one **batched** call —
`GET /internal/users?ids=` — never one call per doctor (no N+1 across services), and cached briefly
in Redis.

**Degrade, never fail (Case 2).** If Identity is down or slow (2s timeout), search still returns the
full result set with a **placeholder name**; prices, slots, and specialties are unaffected and
**booking must never break**. See [integration-and-resilience.md](./integration-and-resilience.md).

## 4. Hot-path indexing & caching
- Every search filter is index-backed (see the table above); no `SELECT *`; no per-doctor query on
  a result page — batch schedule/booking reads with `whereIn`.
- Availability is expensive, so computed windows are **cached** (short TTL, invalidated on
  booking/schedule change) — [scheduling-and-slots.md §4](./scheduling-and-slots.md).
- Hydrated names are cached to keep the Identity call off the median request.

## 5. Budget
Search **< 400ms**; two-week slot computation **< 300ms**. Long or heavy work never runs inline on
the search request path.
