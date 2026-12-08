---
title: Care Service — System Design
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-08-02
tags: [system-design, architecture, router, explanation]
related: [service-card, overview, adr-0001, adr-0002, adr-0003, adr-0010, adr-0013, adr-0015]
---

# Care Service — System Design (router)

Care owns the **medical marketplace** — doctor profiles and credentials, specialties, schedules,
consultations, video sessions, medical records, and help content. It is a synchronous, Tier-1
service on two hot paths (doctor **search** and slot **booking**) and holds only `user_id`
references to Identity, validating user JWTs locally with Identity's shared public key. Two
invariants shape everything: **slots are never stored** (availability is computed per request) and a
doctor can **never** be double-booked (a Postgres `btree_gist` exclusion constraint, not an app
check). This file is a **router** — the detail is sharded so one doc does one job.

## Implementation status
**Phase-1 is complete** — all 11 domain modules are built, review-clean, and unit-tested (integration
+ manual-QA suites are pending live infra): `specialties`, `doctors` (onboarding + self-service),
`doctors-discovery` (public search/detail/slots), `admin` (verification + suspension), `schedules`
(working-hours / exceptions / consultation-types), `patients`, `consultations` (full booking
lifecycle), `records` (medical records + amendments + attachments), `help`, `audit`, and `internal`
(the one S2S surface). Cross-service reach lives in `lib/identity-client` (service-token flow, the
three Identity cases). See the module specs under `docs/<module>/` and the endpoint list in
[service-card.md](./service-card.md).

**Phase-2a adds one module: `ai`** — LLM complaint parsing (`POST /ai/complaint-parses`,
`GET /ai/inferences`), built **inside** Care rather than as the PRD's separate AI service
([ADR 0010](./adr/0010-llm-integration-inside-care.md)). It is implemented, unit- and
integration-tested, and manual-QA'd against the real provider. It owns one table, `ai_inferences` —
a spend-and-outcome record holding **no raw complaint text**
([ADR 0011](./adr/0011-no-raw-complaint-text-at-rest.md)), hard-deleted after 30 days by the
`purge:ai` job. It is **advisory only** (never a clinical artifact, never a booking input), patient-only,
kill-switched (`AI_ENABLED`, default off), token-budgeted fail-closed
([ADR 0012](./adr/0012-token-budget-reserve-reconcile.md)) and circuit-broken. **The dependency edge
is one-way** — `ai → specialties`, `ai → audit`, and nothing depends on `ai` (an architectural test
enforces it; `/api/health` never probes the provider). Known limitations are recorded plainly in
[architecture/future.md](./architecture/future.md) §1.1 and [ai/manual-qa.md](./ai/manual-qa.md): the
red-flag backstop is not clinically validated, is English-only, and matches contiguous phrases only.

**Phase 2b–2d add two sub-modules under `ai`**, each with its own kill switch and its own routes,
sharing one provider seam: **`ai/icd10`** — ICD-10-CM semantic search over pgvector plus a grounded
RAG ask layer, doctor/admin, advisory ([ADR 0013](./adr/0013-vector-store-inside-care.md)); and
**`ai/agent`** — the Phase-2d **booking agent** (OpenAI tool calling), patient-only
([ADR 0015](./adr/0015-booking-agent-tool-calling.md)). The agent adds **no table and no migration**:
its state is Redis-only and its durable record is two `audit_logs` actions. **The model never
writes** — its three tools are read-only, and a consultation is created only by a separate
human-confirmation endpoint with no LLM in its path, through the existing `ConsultationsService`. The
edge stays one-way in both cases: **booking never calls the agent**, so a provider outage cannot
touch the manual booking path. Detail in [booking-agent/spec.md](./booking-agent/spec.md) and
[icd10/spec.md](./icd10/spec.md).

Shared infra the modules build on: the `identity-client` + service-token exchange, the storage
**presigner** (presigned expiring URLs, ADR 0006), the in-process **audit writer** seam,
`requireServiceToken` (service-token-only guard on `/internal/*`), the IP/user **rate-limit**
middleware (plus a fail-**closed** `rateLimitStrict` sibling for the paid AI path),
`withTransaction`/`knex` (service-owned transactions), **idempotency** (Redis-backed, caches **2xx
only**, keyed per **principal**), and — Phase-2a — the `lib/llm-client` provider seam (the only place
`openai` is imported). The 15 tables and every index are in
[architecture/data-model.md](./architecture/data-model.md).

## Architecture shards
| Shard | Read it when you need to… |
|---|---|
| [architecture/overview.md](./architecture/overview.md) | see the overall shape, entry points, and the boundaries the service holds |
| [architecture/data-model.md](./architecture/data-model.md) | look up a table's columns, types, constraints, indexes, FKs, and the exclusion constraint |
| [architecture/api.md](./architecture/api.md) | find an endpoint (mirrors `contracts/openapi.yaml` — the contract wins on conflict) |
| [architecture/scheduling-and-slots.md](./architecture/scheduling-and-slots.md) | understand availability computation, doctor-tz → patient-tz, and idempotent booking |
| [architecture/consultations-lifecycle.md](./architecture/consultations-lifecycle.md) | trace the consultation state machine and its guards |
| [architecture/medical-records.md](./architecture/medical-records.md) | understand clinical-record rules (completed-only, append-only, audit, signed URLs) |
| [architecture/discovery-search.md](./architecture/discovery-search.md) | understand search filters, eligibility, and hot-path indexing/caching |
| [architecture/capacity.md](./architecture/capacity.md) | Care-specific sizing — the slot-computation constraint, load profile, storage growth |
| [architecture/operations.md](./architecture/operations.md) | Care-specific bottlenecks → mitigations and its deployment specifics |
| [architecture/integration-and-resilience.md](./architecture/integration-and-resilience.md) | understand the Identity service-token flow and the three cross-service cases |
| [architecture/security-and-privacy.md](./architecture/security-and-privacy.md) | understand RBAC + ownership, admin-never-clinical, 404-not-403, and audit |
| [architecture/observability.md](./architecture/observability.md) | understand logging, correlation propagation, and health checks |
| [architecture/future.md](./architecture/future.md) | see what shipped of Phase-2 AI (§1.1, inside Care), what is still deferred, and future events |

## Decisions (ADRs)
| ADR | Decision |
|---|---|
| [adr/0001-slots-computed-not-stored.md](./adr/0001-slots-computed-not-stored.md) | availability is computed per request, never materialized into a slots table |
| [adr/0002-overlap-exclusion-constraint.md](./adr/0002-overlap-exclusion-constraint.md) | non-overlap is a DB invariant via a `btree_gist` exclusion constraint |
| [adr/0003-degrade-vs-must-not-degrade-cross-service.md](./adr/0003-degrade-vs-must-not-degrade-cross-service.md) | Identity calls carry opposite failure policies (Case 2 degrades, Case 3 must not) |
| [adr/0004-medical-record-amendments-table.md](./adr/0004-medical-record-amendments-table.md) | frozen records are corrected via an append-only amendments table, never in-place |
| [adr/0005-consultation-price-snapshot.md](./adr/0005-consultation-price-snapshot.md) | price/duration/currency are snapshotted onto the consultation at booking |
| [adr/0006-file-storage-presigned-urls.md](./adr/0006-file-storage-presigned-urls.md) | files live in object storage; the DB holds keys, access is via presigned expiring URLs |
| [adr/0007-care-nfrs-and-capacity.md](./adr/0007-care-nfrs-and-capacity.md) | Care-specific NFRs and capacity sizing (service-altitude; platform targets live in the hub) |
| [adr/0008-care-deployment-specifics.md](./adr/0008-care-deployment-specifics.md) | Care-specific deployment specifics (service-altitude; platform topology lives in the hub) |
| [adr/0009-doctor-supplied-meeting-link.md](./adr/0009-doctor-supplied-meeting-link.md) | consultations carry a doctor-supplied meeting link — Care integrates no video provider |
| [adr/0010-llm-integration-inside-care.md](./adr/0010-llm-integration-inside-care.md) | Phase-2a LLM complaint parsing is a module **inside** Care, not the PRD's separate AI service (a recorded deviation, with an extraction path) |
| [adr/0011-no-raw-complaint-text-at-rest.md](./adr/0011-no-raw-complaint-text-at-rest.md) | an AI inference persists only `input_sha256` + `input_chars` — never the complaint text, in no column, log, or audit field |
| [adr/0012-token-budget-reserve-reconcile.md](./adr/0012-token-budget-reserve-reconcile.md) | AI spend is capped in **tokens** by a reserve→reconcile guard that fails closed, not by a request count or a post-hoc counter |
| [adr/0013-vector-store-inside-care.md](./adr/0013-vector-store-inside-care.md) | the Phase-2b vector store (pgvector, ICD-10 embeddings) also ships **inside** Care — ADR 0010's first extraction trigger, fired and not acted on |
| [adr/0014-icd10-cm-source-and-lay-term-gap.md](./adr/0014-icd10-cm-source-and-lay-term-gap.md) | why ICD-10-CM (not WHO ICD-10), and the measured lay-synonym gap in the CDC source |
| [adr/0015-booking-agent-tool-calling.md](./adr/0015-booking-agent-tool-calling.md) | the booking agent **proposes**, the human confirms, the server executes — `book_consultation` is deliberately not a tool (ADR 0010's second trigger, also deferred) |

---
_Cross-service context (Identity's contract, who-calls-whom, platform data ownership) lives in the
hub: `../vcare-hub/INDEX.md`._
