---
title: Care Service — System Design
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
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

---
_Cross-service context (Identity's contract, who-calls-whom, platform data ownership) lives in the
hub: `../vcare-hub/INDEX.md`._
