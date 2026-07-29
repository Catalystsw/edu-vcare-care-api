---
title: Care Service — Docs Index
owner: care-team
service: care-service
status: stable
last_verified: 2026-07-29
tags: [index, router, care]
related: [service-card, system-design]
---

# Care Service — Docs Index

**Read this first.** Router for the service's docs. Load only what you need. The **Lens** column is
the Diátaxis type (a lens over our existing docs — we do not keep a separate tutorial/how-to/…
folder tree).

## Service-level
| Doc | Read it when you need to… | Lens |
|---|---|---|
| [prd/phase-1.md](./prd/phase-1.md) | the Phase-1 product frame — user stories, build order, scope, integration cases | explanation |
| [service-card.md](./service-card.md) | 30-second summary (owner, deps, endpoints, data) — synced to hub | — |
| [system-design.md](./system-design.md) | route into the architecture shards; understand how the service is shaped | explanation |
| [quickstart.md](./quickstart.md) | run it locally and walk a discovery→booking happy path | tutorial |
| [runbook.md](./runbook.md) | on-call: run locally, health, degrade behavior, double-book / suspension ops | how-to |
| [adr/](./adr/) | understand why a design decision was made | explanation |

## Architecture shards (`system-design.md` routes here)
| Doc | Covers | Lens |
|---|---|---|
| [architecture/overview.md](./architecture/overview.md) | shape, entry points, boundaries this service holds | explanation |
| [architecture/data-model.md](./architecture/data-model.md) | every table: columns, types, constraints, indexes, FKs, the exclusion constraint | reference |
| [architecture/api.md](./architecture/api.md) | endpoint reference (mirrors the contract; contract wins) | reference |
| [architecture/scheduling-and-slots.md](./architecture/scheduling-and-slots.md) | the never-store-slots algorithm, tz handling, idempotent booking | explanation |
| [architecture/consultations-lifecycle.md](./architecture/consultations-lifecycle.md) | the state machine + guards (policy windows, no-show grace, waiting room) | explanation |
| [architecture/medical-records.md](./architecture/medical-records.md) | completed-only, assigned-doctor-only, append-only-after-24h, audit, signed URLs | explanation |
| [architecture/discovery-search.md](./architecture/discovery-search.md) | search filters, sort, eligibility filter, hot-path indexing + caching | explanation |
| [architecture/capacity.md](./architecture/capacity.md) | Care-specific sizing, the slot-computation constraint, storage growth | explanation |
| [architecture/operations.md](./architecture/operations.md) | Care-specific bottlenecks → mitigations, deployment specifics | explanation |
| [architecture/integration-and-resilience.md](./architecture/integration-and-resilience.md) | service-token flow + the three Identity cases (degrade vs must-not-degrade) | explanation |
| [architecture/security-and-privacy.md](./architecture/security-and-privacy.md) | RBAC + ownership, admin-never-clinical, 404-not-403, audit, signed URLs | explanation |
| [architecture/observability.md](./architecture/observability.md) | structured logs, correlation propagation, health checks | how-to |
| [architecture/future.md](./architecture/future.md) | Phase-2 AI service (draft-the-doctor-confirms) and future events | explanation |

## Per-module workflow (`docs/<module>/`)
The per-module dev + review loop (`/brainstorm → /construct-spec → /develop → /write-tests →
/manual-qa → /review-code → /update-docs`) writes `docs/<module>/{brainstorm,spec,tasks,manual-qa}.md`
and `docs/<module>/reviews/`.

Each row's `spec.md` + `tasks.md` are the per-module source. **Phase-1: all modules implemented,
review-clean, and unit-tested; integration + manual-QA suites pending live infra.**

| Module | Read it when you need to… | Status |
|---|---|---|
| [bootstrap/](./bootstrap/) | the app skeleton + cross-cutting infra (lib/pkg, server, health, docker, CI, tests) | implemented |
| [identity-client/](./identity-client/) | the `lib/identity-client` + service-token flow (the three Identity cases) | implemented |
| [specialties/](./specialties/) | the global specialty catalog (public list + admin CRUD) | implemented |
| [doctors/](./doctors/) | doctor onboarding + self-service profile/documents (US1) | implemented |
| [doctors-discovery/](./doctors-discovery/) | public doctor search, detail, and computed slots (US3) | implemented |
| [admin/](./admin/) | admin verification (approve/reject) + suspension (US2, Cases 1/3) | implemented |
| [schedules/](./schedules/) | working-hours, exceptions, consultation-types self-service | implemented |
| [patients/](./patients/) | patient profile + own-records access | implemented |
| [consultations/](./consultations/) | the booking + full consultation lifecycle (US4) | implemented |
| [records/](./records/) | medical records + amendments + attachments (US5) | implemented |
| [help/](./help/) | the help/FAQ library (public read, admin write) | implemented |
| [audit/](./audit/) | the append-only audit trail (table + writer + admin read) | implemented |
| [internal/](./internal/) | the sole S2S surface — `GET /internal/doctors/:userId/summary` | implemented |

## Contracts (source of truth — prose above derives from these)
| Contract | Defines |
|---|---|
| [contracts/openapi.yaml](../contracts/openapi.yaml) | the HTTP API (public + `/internal/*`) |

---
_Cross-service questions (who calls us, Identity's contract, data ownership) → the hub:
`../vcare-hub/INDEX.md`. Don't clone another service just to read it._
