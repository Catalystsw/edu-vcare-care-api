---
title: Architecture — Capacity (Care-specific)
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, capacity, scale, sizing]
related: [operations, scheduling-and-slots, discovery-search, data-model]
---

# Architecture — Capacity (Care-specific)

**Care's slice** of the platform capacity model. The **platform scale tier**, shared-infra sizing, and
cross-service comparison live at platform altitude in the hub —
[`../vcare-hub/architecture/capacity.md`](../../../vcare-hub/architecture/capacity.md); the NFR/SLO
targets are in [`../vcare-hub/architecture/nfr-slo.md`](../../../vcare-hub/architecture/nfr-slo.md). This
page covers only what is specific to Care. **The headline: Care is read/query-bound on search + slot
computation, not CPU-crypto-bound** (that's Identity) — so it scales on request/concurrency, not CPU.

## Care's marketplace shape (within the ~250k / ~30k-DAU platform tier)
| Dimension | Target |
|---|---|
| Doctors (search corpus) | ~3,000 |
| Bookings/day | ~3,000 (peak ~1–2 rps) |
| Peak concurrent consultations (video) | ~300 |
| Consultations table growth | ~1M rows/yr |

The small doctor corpus (~3k) is what keeps search fan-out cheap.

## Load profile (peak)
| Path | Est. peak | Cost profile |
|---|---|---|
| `GET /doctors` (search) | ~3–10 rps | filter query (index-backed, tiny corpus) + **availability fan-out for the result page only** → Redis-cached |
| `GET /doctors/:id/slots` | ~3–10 rps | 2-week slot computation, budget < 300ms, Redis-cached |
| `POST /consultations` (book) | ~1–2 rps | transactional; exclusion-constraint check; contention only on popular slots |
| lifecycle transitions (join/start/complete) | tied to ~300 concurrent | cheap single-row txns |
| record read/write (clinical) | modest | **every read audited** (see storage) |
| `GET /internal/doctors/:userId/summary` | low | single-row internal read |

## The real constraint: slot computation on the hot path
Slots are **computed, never stored** ([scheduling-and-slots.md](./scheduling-and-slots.md), ADR 0001).
Each search page computes availability for the ~20 displayed doctors over a near horizon; each
`/slots` call computes a 2-week window. This is the dominant cost and is defended by a Redis window
cache (short TTL, invalidated on booking/schedule change). A cache-miss storm or high invalidation churn
(busy doctors) pushes recompute onto Postgres — the first thing to watch ([operations.md](./operations.md)).

## Storage
| Table | Growth | Note |
|---|---|---|
| `doctor_profiles` | ~3k rows | tiny; search corpus fits in memory/index easily |
| `consultations` | **~1M rows/yr** | partition by `starts_at` (range) when large; retention for old terminal rows |
| `medical_records` (+ `medical_record_amendments`) | ~1M/yr + few amendments | clinical-legal, immutable history |
| **`audit_logs`** | **fastest-growing** — one row per clinical read + privileged action | partition by `created_at`, retention policy ([operations.md](./operations.md)) |
| attachments / verification docs | in **object storage (S3)**, not Postgres | only keys stored in DB; presigned URLs |

## Connections & Redis
Each ECS task holds a small `knex` pool; app-tier autoscaling is bounded by the Postgres connection
budget (PgBouncer + capped max tasks — platform convention, [hub deployment](../../../vcare-hub/architecture/deployment.md)).
Search/slot reads go to the **read replica**. Redis holds idempotency keys, cached availability windows,
and hydrated Identity names — all TTL'd, all **degrade gracefully** on loss.

## Next tier (dense marketplace / ~5M platform users) — deferred
`consultations` + `audit_logs` partitioning becomes mandatory, the search corpus (more doctors) makes
the availability fan-out the first bottleneck, and a read-model/materialized availability cache may be
warranted. Not built now; recorded so current choices don't foreclose them. See [future.md](./future.md).
