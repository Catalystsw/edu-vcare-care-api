---
title: Care Service — Docs Index
owner: care-team
service: care-service
status: stable
last_verified: 2026-08-02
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
| [architecture/future.md](./architecture/future.md) | what is still deferred: the **two** remaining Phase-2 AI capabilities and future events (**§1 amended three times — complaint parsing shipped inside Care on 2026-07-31 (ADR 0010), then ICD-10 search + RAG (ADR 0013), then the booking agent on 2026-08-02 (ADR 0015)**) | explanation |

## Per-module workflow (`docs/<module>/`)
The per-module dev + review loop (`/brainstorm → /construct-spec → /develop → /write-tests →
/manual-qa → /review-code → /update-docs`) writes `docs/<module>/{brainstorm,spec,tasks,manual-qa}.md`
and `docs/<module>/reviews/`.

Each row's `spec.md` + `tasks.md` are the per-module source. **Phase-1: all modules implemented,
review-clean, and unit-tested; integration + manual-QA suites pending live infra.** **Phase-2a: the
`ai` module is implemented, unit- and integration-tested, and manual-QA'd against the real provider.**
**Phase-2b: the `icd10` module is implemented, unit-tested, and manual-QA'd (36/36 curl cases)
against real pgvector and the real provider; a Jest integration suite is still owed.**
**Phase-2d: the `booking-agent` module is implemented, unit-tested (97), integration-tested (28), and
manual-QA'd with one real end-to-end run against the real provider.**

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
| [ai/](./ai/) | Phase-2a LLM complaint parsing — advisory routing hint, spend-guarded, kill-switched (ADR 0010) | implemented (Phase 2a) |
| [icd10/](./icd10/) | Phase-2b ICD-10-CM semantic search (embeddings + pgvector) **and Phase-2c RAG** over it (ADR 0013) | implemented (Phase 2b + 2c) |
| [booking-agent/](./booking-agent/) | Phase-2d conversational booking via **OpenAI tool calling** — three read-only tools, a server-authored offer, and a human confirmation that books through the existing `ConsultationsService` (ADR 0015) | implemented (Phase 2d) |

## AI module (Phase 2a) — the per-doc breakdown
Shipped **inside** Care rather than as the PRD's separate AI service ([ADR 0010](./adr/0010-llm-integration-inside-care.md)).
Read the spec before touching anything under `src/app/ai/` or `src/lib/llm-client/`.

| Doc | Read it when you need to… | Lens |
|---|---|---|
| [ai/brainstorm.md](./ai/brainstorm.md) | see the approved brief — the options weighed and the decisions settled before the spec | explanation |
| [ai/spec.md](./ai/spec.md) | the as-built contract, schema, prompt design, validation chain, spend guard, rules, and error codes | reference |
| [ai/tasks.md](./ai/tasks.md) | check what is done, and read the 12 as-built deviations from the spec | reference |
| [ai/manual-qa.md](./ai/manual-qa.md) | see what was actually verified against the real provider — 50 pass / 1 fail / 8 not-verified, and the measured red-flag backstop limitations | how-to |
| [adr/0010-llm-integration-inside-care.md](./adr/0010-llm-integration-inside-care.md) | understand why the LLM lives inside Care, and the extraction path back out | explanation |

## ICD-10 module (Phase 2b + 2c) — the per-doc breakdown
Embeddings-based ICD-10-CM code search **plus a RAG layer over it**, shipped **inside** Care as a sub-module of `ai`
([ADR 0013](./adr/0013-vector-store-inside-care.md)) — knowingly deferring the extraction that
ADR 0010 named a vector store as the trigger for. Read the spec before touching anything under
`src/app/ai/icd10/` or `src/lib/llm-client/embeddings.ts`.

| Doc | Read it when you need to… | Lens |
|---|---|---|
| [icd10/brainstorm.md](./icd10/brainstorm.md) | see the options weighed — placement, model/dimensions, chunking, corpus, retrieval, guards | explanation |
| [icd10/spec.md](./icd10/spec.md) | the as-built contract, schema, chunk template, guard order, spend guard, error codes, ingest contract | reference |
| [icd10/tasks.md](./icd10/tasks.md) | check what is done, and read the 9 as-built deviations | reference |
| [icd10/ingestion-walkthrough.md](./icd10/ingestion-walkthrough.md) | **start here** — plain-English walk through one real code: CDC file → parsed → **exactly what text gets embedded** → numbers → index | explanation |
| [icd10/manual-qa.md](./icd10/manual-qa.md) | see what was actually verified against real pgvector + the real provider — 36/36 curl cases, measured retrieval quality, and the live RAG demos | how-to |
| [adr/0013-vector-store-inside-care.md](./adr/0013-vector-store-inside-care.md) | understand why pgvector lives in Care, the ~520 MiB cost, and the sharpened extraction trigger | explanation |
| [adr/0014-icd10-cm-source-and-lay-term-gap.md](./adr/0014-icd10-cm-source-and-lay-term-gap.md) | understand why ICD-10-CM (not WHO ICD-10), and the **measured** lay-synonym gap | explanation |
| [adr/0011-no-raw-complaint-text-at-rest.md](./adr/0011-no-raw-complaint-text-at-rest.md) | understand why only `input_sha256` + `input_chars` persist — and what that costs when a parse goes wrong | explanation |
| [adr/0012-token-budget-reserve-reconcile.md](./adr/0012-token-budget-reserve-reconcile.md) | understand why spend is capped in tokens by reserve→reconcile, not by a request count or a post-hoc counter | explanation |

## Booking-agent module (Phase 2d) — the per-doc breakdown
Conversational discovery→booking driven by **OpenAI function calling**, shipped **inside** Care as a
sub-module of `ai`, beside `icd10` ([ADR 0015](./adr/0015-booking-agent-tool-calling.md)) — the second
time ADR 0010's stated extraction trigger fired without being acted on. **The model never writes:**
its three tools are read-only, `propose_booking` returns a server-authored offer, and the booking is
made by a separate endpoint with no LLM in its path. Read the spec before touching anything under
`src/app/ai/agent/` or `LlmClient.createWithTools`.

| Doc | Read it when you need to… | Lens |
|---|---|---|
| [booking-agent/brainstorm.md](./booking-agent/brainstorm.md) | see the options weighed — placement, may-the-model-book, tool set, grounding, injection, session state, guards | explanation |
| [booking-agent/spec.md](./booking-agent/spec.md) | the as-built contract, middleware order, the `createWithTools` seam, the three tools + their query→index mapping, the grounding set, Redis keys and TTLs, loop caps, audit, 31 business rules, error codes, the 5 env vars | reference |
| [booking-agent/tasks.md](./booking-agent/tasks.md) | check what is done, and read the **12 as-built deviations** — including the late simplification that removed a migration, a spend guard and 9 env vars | reference |
| [booking-agent/manual-qa.md](./booking-agent/manual-qa.md) | see the one real end-to-end run against the real provider — token counts per turn, the created consultation, both audit rows, and the Identity-degrade finding | how-to |
| [adr/0015-booking-agent-tool-calling.md](./adr/0015-booking-agent-tool-calling.md) | understand why `book_consultation` is deliberately **not** a tool, what the grounding set does and does not buy, and the sharpened extraction trigger | explanation |
| [adr/0012-token-budget-reserve-reconcile.md](./adr/0012-token-budget-reserve-reconcile.md) | understand why a multi-call turn reserves a **worst-case turn** up front and reconciles in `finally` | explanation |

## Contracts (source of truth — prose above derives from these)
| Contract | Defines |
|---|---|
| [contracts/openapi.yaml](../contracts/openapi.yaml) | the HTTP API (public + `/internal/*`) |

---
_Cross-service questions (who calls us, Identity's contract, data ownership) → the hub:
`../vcare-hub/INDEX.md`. Don't clone another service just to read it._
