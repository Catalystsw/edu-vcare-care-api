---
title: Care Service — API Reference
owner: care-team
service: care-service
status: stable
diataxis: reference
last_verified: 2026-08-02
tags: [architecture, api, http, reference, ai, icd10, booking-agent]
related: [system-design, security-and-privacy, scheduling-and-slots, adr-0010, adr-0013, adr-0015]
---

# API Reference (reference)

Human-readable mirror of [`contracts/openapi.yaml`](../../contracts/openapi.yaml). **The contract is
the source of truth** — if this page and the OpenAPI file disagree, the contract wins; fix this page.

## Conventions
- **Base path:** all routes are mounted under `/api` (e.g. `POST /api/consultations`). `/internal/*`
  is network-isolated and mounted separately.
- **Auth:** public/user routes use `cookieAuth` — a user JWT validated locally against Identity's
  shared public key. `/internal/*` uses `bearerAuth` — a scoped service token; **user tokens are
  rejected** on internal routes.
- **Envelopes:** success `{ success:true, data, meta? }`; error
  `{ success:false, error:{ code, message, correlationId } }`.
- **Lists:** cursor-paginated (`cursor`, `limit` ≤ 100, `sortBy`, `sortOrder`); `meta` carries
  `nextCursor`, `hasMore`, `count`.
- **Writes:** carry an `Idempotency-Key` header; booking/reschedule/cancel are `strict:true` (missing
  key → `400`).
- **Ownership:** cross-owner access to a sensitive resource returns **`404`, not `403`** (see
  [security-and-privacy.md](./security-and-privacy.md)).
- **Rate-limited:** the public search (`GET /doctors`) and booking (`POST /consultations`); other
  public GETs are lightly throttled.
- **Files:** verification documents and record attachments use **presigned object-storage URLs**
  (upload via a minted PUT URL, download via a short-lived signed GET) — ADR 0006.
- **Video:** Care does **not** integrate a video provider. The assigned doctor **manually sets a
  meeting link** on the consultation; `join` surfaces it within the session window (ADR 0009).

## Operational — `ops`
| Method & path | Purpose | Auth |
|---|---|---|
| `GET /api/health` | liveness/readiness: Postgres + Redis (fatal), Identity reachability (non-fatal); `200 ok` / `503 degraded` | public |

## Specialties — `specialties`
| Method & path | Purpose | Auth |
|---|---|---|
| `GET /specialties` | list the specialty catalog | public (user) |
| `POST /specialties` | create a specialty | admin |
| `PATCH /specialties/:id` | update a specialty | admin |

## Doctor onboarding & self-service — `doctors`, `schedule`
| Method & path | Purpose | Auth |
|---|---|---|
| `POST /doctors/apply` | start a doctor application (creates a `pending` profile) | user |
| `GET /doctors/me` | the caller's own doctor profile | doctor |
| `PATCH /doctors/me` | update own profile (headline, bio, fee, tz, accepting) | doctor |
| `POST /doctors/me/documents/upload-url` | mint a presigned PUT URL + object key for a credential file | doctor |
| `POST /doctors/me/documents` | record an uploaded verification document (by key) | doctor |
| `GET /doctors/me/application` | own application + verification status | doctor |
| `GET /doctors/me/working-hours` | own weekly working hours | doctor |
| `PUT /doctors/me/working-hours` | full replace of weekly working hours | doctor |
| `GET /doctors/me/exceptions` | own schedule exceptions | doctor |
| `POST /doctors/me/exceptions` | add a day-off / custom-hours exception | doctor |
| `DELETE /doctors/me/exceptions/:id` | remove an exception | doctor |
| `GET /doctors/me/consultation-types` | own consultation types | doctor |
| `POST /doctors/me/consultation-types` | add a consultation type | doctor |
| `PATCH /doctors/me/consultation-types/:id` | update a consultation type | doctor |

## Doctor discovery — `doctors`
| Method & path | Purpose | Auth |
|---|---|---|
| `GET /doctors` | search doctors (specialty, language, price, availability); eligibility-filtered; rate-limited | public (user) |
| `GET /doctors/:id` | public doctor detail | public (user) |
| `GET /doctors/:id/slots` | **computed** availability (never stored); doctor-tz → patient-tz; ≤ 60-day horizon | public (user) |

## Admin — `admin`
| Method & path | Purpose | Auth |
|---|---|---|
| `GET /admin/applications` | list doctor applications | admin |
| `GET /admin/applications/:id` | application detail incl. documents (signed URLs) | admin |
| `PATCH /admin/applications/:id/approve` | approve → Identity `status=active` (Case 1) | admin |
| `PATCH /admin/applications/:id/reject` | reject → Identity `status=rejected` (Case 1) | admin |
| `PATCH /admin/doctors/:id/suspend` | suspend → Identity `status=suspended` (Case 3, must-not-degrade); flags future consultations | admin |

## Patients — `patients`
| Method & path | Purpose | Auth |
|---|---|---|
| `GET /patients/me` | own patient profile | patient |
| `PATCH /patients/me` | update own patient profile | patient |
| `GET /patients/:id` | patient profile by id | self, or a doctor who has consulted them |
| `GET /patients/:id/records` | that patient's records | self (read-only), or the assigned doctor; **audited** |

## Consultations — `consultations`
| Method & path | Purpose | Auth |
|---|---|---|
| `POST /consultations` | book (transactional + idempotent, `strict`); overlap → `409` | patient (verified email) |
| `GET /consultations` | list own consultations (patient or doctor view) | user |
| `GET /consultations/:id` | consultation detail | participant only |
| `PATCH /consultations/:id/reschedule` | reschedule (outside policy window for patients) | participant; `strict` idempotent |
| `PATCH /consultations/:id/cancel` | cancel (outside policy window for patients; admins unrestricted) | participant/admin; `strict` idempotent |
| `PATCH /consultations/:id/meeting-link` | set/update the video meeting link (doctor-supplied) | assigned doctor |
| `PATCH /consultations/:id/join` | mark joined; surfaces the doctor's meeting link within the session window | participant |
| `PATCH /consultations/:id/start` | doctor moves `waiting → in_progress` | assigned doctor |
| `PATCH /consultations/:id/complete` | doctor moves `in_progress → completed` | assigned doctor |
| `PATCH /consultations/:id/no-show` | mark `no_show` (only after start + grace) | assigned doctor/admin |
| `GET /consultations/waiting-room` | doctor's currently waiting patients | doctor |
| `GET /consultations/calendar` | doctor's calendar over a range | doctor |

## Medical records — `records`
| Method & path | Purpose | Auth |
|---|---|---|
| `POST /consultations/:id/record` | create the record (consultation must be `completed`) | assigned doctor; **audited** |
| `GET /records/:id` | read a record (clinical fields) | assigned doctor or the record's patient; **audited** |
| `PATCH /records/:id` | edit (< 24h) or **amend** (≥ 24h, append-only via `medical_record_amendments`) | assigned doctor; **audited** |
| `GET /records/:id/amendments` | list the record's amendment history | assigned doctor or the record's patient; **audited** |
| `POST /records/:id/attachments/upload-url` | mint a presigned PUT URL + key for an attachment | assigned doctor |
| `POST /records/:id/attachments` | record an uploaded attachment (by key); response carries a short-lived signed GET URL | assigned doctor; **audited** |
| `DELETE /records/:id/attachments/:aid` | remove an attachment (soft-delete) | assigned doctor; **audited** |

## Help content — `help`
| Method & path | Purpose | Auth |
|---|---|---|
| `GET /help-articles` | list published articles (filter by audience/category) | public (user) |
| `GET /help-articles/:id` | article detail | public (user) |
| `POST /help-articles` | create | admin |
| `PATCH /help-articles/:id` | update | admin |
| `DELETE /help-articles/:id` | delete | admin |

## Audit — `audit`
| Method & path | Purpose | Auth |
|---|---|---|
| `GET /audit-logs` | query the audit trail (no clinical content stored) | admin |

## AI (Phase 2a) — `ai`
Advisory routing hints, never clinical. Both endpoints are **`patient`-only** (a `doctor` or `admin`
token gets `403`) and the whole surface is kill-switched by `AI_ENABLED` (default off) — see
[ADR 0010](../adr/0010-llm-integration-inside-care.md).

| Method & path | Purpose | Auth |
|---|---|---|
| `POST /ai/complaint-parses` | parse a free-text complaint into structured symptoms / duration / urgency / suggested specialty; returns **`200`** (a computation with a spend record, not an addressable resource — there is no GET-by-id) | patient; optional `Idempotency-Key` (**non-strict**); **audited** |
| `GET /ai/inferences` | the caller's **own** spend-and-outcome history, cursor-paginated, fixed `created_at DESC, id DESC` (no `sortBy`) | patient; scoped query — another user's cursor yields an empty page |

Beyond the usual `400/401/403`, `POST /ai/complaint-parses` has a wide failure surface, all in the
shared envelope: `422 AiRefused` (model refusal / content filter) · `429 TooManyRequests` or
`AiDailyTokenBudgetExceeded` (**both carry `Retry-After`** — the window remainder, or the seconds to
UTC midnight) · `500 AuditWriteFailed` (the audit entry shares the persist transaction, so nothing
commits and no unaudited output is returned) · `502 AiOutputInvalid` / `AiResponseIncomplete` (a
truncated response is **never** partially parsed) · `503 AiDisabled` / `AiUnavailable` /
`AiSpendGuardUnavailable` / `AiGlobalTokenBudgetExceeded` / `RateLimiterUnavailable` (the last two
Redis paths **fail closed** — an endpoint that spends money must not become unmetered).

`advisory` in the response is a **server-authored constant**, never model prose; `suggestedSpecialty`
is a catalog object the specialties service returned, so a fabricated slug is structurally impossible.
The complaint text is never stored or logged ([ADR 0011](../adr/0011-no-raw-complaint-text-at-rest.md)).

## ICD-10 (Phase 2b/2c) — `icd10`
Advisory coding suggestions, never clinical. **`doctor` + `admin` only** (patients are excluded — a
diagnosis-code picker invites self-diagnosis); kill-switched by `ICD10_SEARCH_ENABLED` /
`ICD10_ASK_ENABLED` — see [ADR 0013](../adr/0013-vector-store-inside-care.md) and
[icd10/spec.md](../icd10/spec.md).

| Method & path | Purpose | Auth |
|---|---|---|
| `GET /ai/icd10/search` | ranked ICD-10-CM suggestions; `mode` is `exact_code` (indexed lookup, zero tokens) or `semantic` (embedding + cosine kNN) | doctor, admin |
| `POST /ai/icd10/ask` | RAG over the retrieved shortlist — the model reranks and explains, grounded server-side (an invented code is a `502`) | doctor, admin |

## Booking agent (Phase 2d) — `booking-agent`
Conversational discovery→booking via **OpenAI tool calling**. Both endpoints are **`patient`-only**
and the surface is kill-switched by `BOOKING_AGENT_ENABLED` (default off) — see
[ADR 0015](../adr/0015-booking-agent-tool-calling.md) and
[booking-agent/spec.md](../booking-agent/spec.md).

| Method & path | Purpose | Auth |
|---|---|---|
| `POST /ai/booking-agent/messages` | one bounded tool-calling turn; returns model prose **plus** at most one server-authored offer. Read-only tools — **nothing is booked here** | patient; **no** `Idempotency-Key` (no domain row is written) |
| `POST /ai/booking-agent/bookings` | the human confirmation → a real consultation via the existing `ConsultationsService.book()`. **No LLM in this path** | patient; **`Idempotency-Key` required (strict)**; **audited** (`agent.booking_confirmed`) |

The confirmation body is `{sessionId, proposalId}` and **nothing else** — the client cannot state the
booking's terms, so a compromised client or an injected instruction cannot produce a consultation on
terms the patient was never shown. Every doctor id, type id and slot instant the model uses is
checked against what the session actually retrieved.

Beyond the usual `400/401/403`: `404 BookingAgentSessionNotFound` / `BookingAgentProposalNotFound`
(unknown, expired **and** foreign are deliberately identical) · `409 BookingAgentProposalStale` or
booking's own `SlotUnavailable` · `422 BookingAgentRefused` · `502 BookingAgentOutputInvalid` /
`BookingAgentLoopExhausted` · `503 BookingAgentDisabled` / `BookingAgentUnavailable`, plus the shared
AI budget and rate-limiter codes (`AiDailyTokenBudgetExceeded`, `AiGlobalTokenBudgetExceeded`,
`AiSpendGuardUnavailable`, `RateLimiterUnavailable`).

## Internal — `internal`
| Method & path | Purpose | Auth |
|---|---|---|
| `GET /internal/doctors/:userId/summary` | doctor summary for Identity/admin tooling | `bearerAuth` service token only; network-isolated; user tokens rejected |
