---
title: "ADR 0007: Care service NFRs and capacity posture"
owner: care-team
service: care-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, nfr, capacity, service-scope]
related: [capacity, operations, scheduling-and-slots]
---

# ADR 0007 — Care service NFRs and capacity posture

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** care-team
- **Service-scope.** The **platform** scale tier + SLOs are a hub decision —
  [hub ADR 0005](../../../vcare-hub/adr/0005-platform-scale-tier-and-slos.md). This ADR records only
  the **Care-specific** capacity posture that refines them.

## Context
Within the platform's regional-growth tier, Care has its own load shape and its own performance
budgets, distinct from Identity: Care is **read/query-bound** on search + slot computation, not
CPU-crypto-bound.

## Decision
| NFR (Care-specific) | Value |
|---|---|
| Marketplace shape | ~3,000 doctors · ~3,000 bookings/day · ~300 peak concurrent consultations · ~1M consultations/yr |
| Dominant constraint | **slot computation on the hot path** (computed, never stored — ADR 0001) |
| Autoscaling signal | **request / concurrency** (Care is request-bound, unlike Identity's CPU) |
| Search latency | < 400 ms p95 |
| Two-week slot computation | < 300 ms |
| Booking horizon | 60 days; cancel/reschedule policy window default 2h |
| Fastest-growing table | `audit_logs` (every clinical read audited) → partition by `created_at` + retention |
| `consultations` growth | ~1M/yr → partition by `starts_at` + retention before it grows large |
| Clinical-record retention | immutable clinical-legal history; amendments preserved (ADR 0004) |

Platform-level targets Care inherits (availability 99.9%, the degrade-vs-must-not-degrade failure
policy) are **not** re-decided here — see hub ADR 0005 / [nfr-slo.md](../../../vcare-hub/architecture/nfr-slo.md).

## Consequences
- ➕ Care sizes against the platform tier without re-deciding it; its request-bound scaling signal is
  explicit (avoids sizing it like the CPU-bound Identity).
- ➕ The growth risks (`audit_logs`, `consultations`) have named mitigations ([operations.md](./operations.md)).
- ➖ Slot-cache pressure is the acknowledged hot-path cost of not storing slots (ADR 0001).

## Alternatives considered
- **Materialize/store slots** — removes recompute cost but reintroduces the staleness/write-amplification
  ADR 0001 rejected; deferred to the next tier. Rejected for MVP.
- **CPU-based autoscaling** — wrong signal for a request-bound service; would under/over-scale. Rejected.
