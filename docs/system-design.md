---
title: Care Service — System Design
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-29
tags: [system-design, architecture, router, explanation]
related: [service-card, overview, adr-0001, adr-0002, adr-0003]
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

Shared infra the modules build on: the `identity-client` + service-token exchange, the storage
**presigner** (presigned expiring URLs, ADR 0006), the in-process **audit writer** seam,
`requireServiceToken` (service-token-only guard on `/internal/*`), the IP/user **rate-limit**
middleware, `withTransaction`/`knex` (service-owned transactions), and **idempotency** (Redis-backed,
caches **2xx only**, keyed per **principal**). The 14 tables and every index are in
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
| [architecture/future.md](./architecture/future.md) | see the Phase-2 AI service and future events (out of MVP scope) |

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

---
_Cross-service context (Identity's contract, who-calls-whom, platform data ownership) lives in the
hub: `../vcare-hub/INDEX.md`._
