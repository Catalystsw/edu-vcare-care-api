---
title: Care Service — Service Card
owner: care-team
service: care-service
status: stable
last_verified: 2026-08-02
tags: [service-card, catalog]
related: [index, runbook, system-design]
sync_to_hub: catalog/care-service.card.md
---

# Service Card — care-service

> This is the **cross-cutting summary** that the hub's CI syncs into
> `../vcare-hub/catalog/care-service.card.md`. Keep it short and current; it is what other teams
> (and agents) read to understand this service without cloning it.

| Field | Value |
|---|---|
| **Name** | care-service |
| **Repo** | `vcare-care-api` |
| **Owner** | care-team |
| **Status** | active |
| **Tier** | 1 (sync, critical path — search/booking hot paths) |
| **Runtime** | Node.js + TypeScript, Express v5; deployed on AWS ECS Fargate behind an ALB (autoscaled on request/concurrency) |
| **Datastore** | PostgreSQL Multi-AZ (own schema, `btree_gist` overlap exclusion, **`pgvector` for ICD-10 embeddings — requires the `pgvector/pgvector:pg16` image**) + read replica, Redis (idempotency, cached availability, profile hydration, **AI token budgets / content-hash cache / breaker mirror**), object storage (S3) for files |
| **Scale target** | ~3,000 doctors · ~3,000 bookings/day · ~300 peak concurrent consultations — read/query-bound (see [architecture/capacity.md](./architecture/capacity.md)) |

## Responsibilities
Owns the **medical marketplace**: doctor profiles + credentials, specialties, schedules,
consultations (doctor-supplied meeting links — no video-provider integration), medical records, and
help content. Computes availability per
request (**slots are never stored**) and guarantees a doctor can never be double-booked. Holds only
`user_id` **references** to Identity — never a password, never a token, never an Identity DB read.

As of **Phase 2a** it also hosts **LLM** surfaces — four of them by Phase 2d: complaint parsing into
an advisory routing hint, ICD-10 semantic search, the ICD-10 RAG ask layer, and the **booking agent**
(OpenAI tool calling). Each has its **own kill switch** (`AI_ENABLED`, `ICD10_SEARCH_ENABLED`,
`ICD10_ASK_ENABLED`, `BOOKING_AGENT_ENABLED` — all default off), is token-budgeted and
circuit-broken, and **no other Care path depends on any of them** — see
[adr/0010-llm-integration-inside-care.md](./adr/0010-llm-integration-inside-care.md),
[0013](./adr/0013-vector-store-inside-care.md) and
[0015](./adr/0015-booking-agent-tool-calling.md). The booking agent's model **never writes**: its
three tools are read-only and a booking is created only by a separate human-confirmation endpoint,
through the same `ConsultationsService.book()` as the manual path.

**Status:** Phase-1 complete — all 11 domain modules built, review-clean, unit-tested (integration +
manual-QA pending live infra): specialties, doctors (onboarding/self-service), doctors-discovery,
admin, schedules, patients, consultations, records, help, audit, internal (+ `lib/identity-client`).
**Phase-2a complete** — the `ai` module (LLM complaint parsing) is built, unit- and
integration-tested, and manual-QA'd against the real provider. **Phase-2b/2c complete** — ICD-10
search + RAG. **Phase-2d complete** — the `booking-agent` module (tool calling) is built, unit-tested
(97), integration-tested (28), and verified end-to-end against the real provider.

## Data owned
Profiles & credentials: `doctor_profiles`, `verification_documents`, `patient_profiles`.
Catalog & schedule: `specialties`, `doctor_specialties`, `working_hours`, `schedule_exceptions`,
`consultation_types`. Consultations & clinical: `consultations`, `medical_records`,
`medical_record_amendments`, `record_attachments`. Content & audit: `help_articles`, `audit_logs`.
ICD-10 (Phase 2b): `icd10_codes` — the ICD-10-CM FY2026 **public reference catalog** (98,186 entries)
plus one `halfvec(1536)` embedding each. Never clinical, never patient data; written only by
`npm run ingest:icd10`. **No FK to `medical_records`** — suggestions are advisory.

AI (Phase 2a): `ai_inferences` — a spend-and-outcome record, **hard-deleted after 30 days**, holding
**no raw complaint text** (only `input_sha256` + `input_chars`; ADR 0011). See
[architecture/data-model.md](./architecture/data-model.md).

Booking agent (Phase 2d): **no table and no migration.** Conversation state and booking offers live
only in Redis (`agent:sess:*`, 30 min; `agent:prop:*`, 10 min), and the durable record is two
append-only `audit_logs` actions (`agent.booking_proposed`, `agent.booking_confirmed`). A consultation
booked through the agent is an ordinary `consultations` row — there is no agent-flavoured variant.

## Endpoints (live)
Full contract in [`contracts/openapi.yaml`](../contracts/openapi.yaml) (the source of truth). All under
`/api` except `/internal/*` (network-isolated, service-token only) and `/api/health`.

| Area | Endpoints |
|---|---|
| **Specialties** | `GET /specialties` (public) · `POST /specialties` · `PATCH /specialties/{id}` (admin) |
| **Doctors — onboarding/self** | `POST /doctors/apply` · `GET /doctors/me` · `PATCH /doctors/me` · `POST /doctors/me/documents/upload-url` · `POST /doctors/me/documents` · `GET /doctors/me/application` |
| **Doctors — discovery (public)** | `GET /doctors` (search) · `GET /doctors/{id}` (detail) · `GET /doctors/{id}/slots` |
| **Schedules (doctor self)** | `GET`/`PUT /doctors/me/working-hours` · `GET`/`POST /doctors/me/exceptions` · `DELETE /doctors/me/exceptions/{id}` · `GET`/`POST /doctors/me/consultation-types` · `PATCH /doctors/me/consultation-types/{id}` |
| **Admin** | `GET /admin/applications` · `GET /admin/applications/{id}` · `PATCH /admin/applications/{id}/approve` · `PATCH /admin/applications/{id}/reject` · `PATCH /admin/doctors/{id}/suspend` |
| **Patients** | `GET /patients/me` · `PATCH /patients/me` · `GET /patients/{id}` · `GET /patients/{id}/records` |
| **Consultations** | `POST /consultations` (patient book) · `GET /consultations` · `GET /consultations/waiting-room` · `GET /consultations/calendar` · `GET /consultations/{id}` · `PATCH /consultations/{id}/{reschedule\|cancel\|meeting-link\|join\|start\|complete\|no-show}` |
| **Records** | `POST /consultations/{id}/record` · `GET /records/{id}` · `PATCH /records/{id}` · `GET /records/{id}/amendments` · `POST /records/{id}/attachments/upload-url` · `POST /records/{id}/attachments` · `DELETE /records/{id}/attachments/{aid}` |
| **Help** | `GET /help-articles` · `GET /help-articles/{id}` (public) · `POST /help-articles` · `PATCH /help-articles/{id}` · `DELETE /help-articles/{id}` (admin) |
| **Audit** | `GET /audit-logs` (admin) |
| **AI (Phase-2a)** | `POST /ai/complaint-parses` · `GET /ai/inferences` (patient-only; advisory, never clinical) |
| **ICD-10 (Phase-2b/2c)** | `GET /ai/icd10/search` (retrieval, no LLM) · `POST /ai/icd10/ask` (RAG — grounded LLM answer over the retrieved shortlist). Doctor/admin; advisory, never clinical |
| **Booking agent (Phase-2d)** | `POST /ai/booking-agent/messages` (one tool-calling turn; read-only tools, returns a server-authored offer) · `POST /ai/booking-agent/bookings` (human confirmation → a real consultation; **no LLM in this path**, strict `Idempotency-Key`). Patient-only |
| **Internal (S2S)** | `GET /internal/doctors/{userId}/summary` (service-token only) |
| **Health** | `GET /api/health` (DB + Redis) |

## Depends on
| Kind | Source | For | Failure policy |
|---|---|---|---|
| API (read) | Identity `GET /internal/users?ids=` | batch profile hydration for search/lists | **degrade, never fail** — placeholder name; booking must never break |
| API (write) | Identity `PATCH /internal/users/:id/status` → active/rejected | verification unlock (Case 1) | synchronous, required |
| API (write) | Identity `PATCH /internal/users/:id/status` → suspended | suspension revokes sessions (Case 3) | **must NOT degrade** — retry until success + alert |
| API (write) | **OpenAI Responses API** — `POST {OPENAI_BASE_URL}/responses` (Phase-2a) | complaint parsing (advisory routing hint) | **degrade visibly** — `503 AiDisabled`/`AiUnavailable` in the shared envelope; kill-switched, token-budgeted (fail-closed), circuit-broken, 10s timeout + one bounded retry, `store:false`. **No core path depends on it** and `/api/health` never probes it |

All Identity calls use a short-lived scoped **service token**, 2s timeout + retry/backoff, and
propagate `correlationId`. JWTs are validated locally against Identity's shared **public key**.
The OpenAI call is **not** a service-token call and carries no user identity — only `sha256(userId)`
as an abuse signal; the SDK is confined to `src/lib/llm-client/`.
| API (write) | **OpenAI Embeddings API** — `POST {OPENAI_BASE_URL}/embeddings` (Phase-2b) | one query embedding per uncached ICD-10 search, and the one-time catalog ingest | **degrade visibly** — `503 Icd10SearchDisabled`/`Icd10SearchUnavailable`; separate kill switch (`ICD10_SEARCH_ENABLED`), separate token budget (fail-closed), own circuit breaker, 24h query cache. Exact-code lookups keep working while it is down. **No core path depends on it** and `/api/health` never probes it |
| API (write) | **OpenAI Responses API with tools** — `POST {OPENAI_BASE_URL}/responses` (Phase-2d) | the booking agent's tool-calling turns (up to `BOOKING_AGENT_MAX_MODEL_CALLS` provider calls per HTTP request) | **degrade visibly** — `503 BookingAgentDisabled`/`BookingAgentUnavailable`; own kill switch (`BOOKING_AGENT_ENABLED`), shared AI token budget + RPM (reserved as a worst-case TURN), shared breaker with complaint parsing, per-call 20s timeout under a 45s whole-turn deadline, loop capped on model calls AND tool calls, `store:false`. **Manual booking is completely unaffected** while it is down, and `/api/health` never probes it |

## Emits
| Event | When |
|---|---|
| _(none — MVP)_ | Async notifications and events are a future iteration; see [architecture/future.md](./architecture/future.md). |
| _(none — AI red flags)_ | An emergency-level complaint parse escalates by **flag + audit entry + a `warn` log only**. There is no notification service, so **no human is automatically paged**. |

## Contracts
- HTTP: [`contracts/openapi.yaml`](../contracts/openapi.yaml) (public + `/internal/*`)

## Key links
- Docs index: [docs/INDEX.md](./INDEX.md)
- System design: [docs/system-design.md](./system-design.md)
- Runbook: [docs/runbook.md](./runbook.md)
