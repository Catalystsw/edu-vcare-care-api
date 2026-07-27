---
title: Architecture — Operations & Bottlenecks (Care-specific)
owner: care-team
service: care-service
status: stable
diataxis: explanation
last_verified: 2026-07-23
tags: [architecture, operations, bottlenecks, ecs]
related: [capacity, observability, security-and-privacy, discovery-search]
---

# Architecture — Operations & Bottlenecks (Care-specific)

**Care's** scaling bottlenecks and the parts of its deployment specific to this service. The **platform
deployment conventions** it inherits — ECS Fargate + ALB runtime, VPC, the public/internal ALB isolation
pattern, RDS Multi-AZ + replica, PgBouncer, ElastiCache, Secrets Manager, CI/CD, environments — live at
platform altitude in [`../vcare-hub/architecture/deployment.md`](../../../vcare-hub/architecture/deployment.md).
This page records what is Care-specific and links up.

## Expected bottlenecks → mitigations (Care)
| # | Bottleneck | Why it bites | Mitigation |
|---|---|---|---|
| 1 | **Slot-computation cache pressure** (dominant) | Slots are computed per request; cache misses / high invalidation churn push recompute onto Postgres. | Redis window cache (short TTL); **compute availability only for the result page's doctors**, not the whole corpus; invalidate precisely on booking/schedule change; reads → replica. |
| 2 | **Search availability fan-out** | `GET /doctors` filters + derives availability across a result page. | Small corpus (~3k) + index-backed filters (GIN languages, verification_status, specialty join); batch reads (`whereIn`), never per-doctor queries; cache windows. |
| 3 | **Booking contention** | Concurrent inserts for one popular slot serialize at `excl_consultations_no_overlap`; losers get `23P01` → 409. | Correct by construction (exclusion constraint + `strict` idempotency); client retries on 409; monitor the **409 rate** as a contention signal (not a data-integrity risk). |
| 4 | **`audit_logs` growth + on-read-path write** | Every clinical read is audited, and the audit write is **not best-effort** (audit fail → request fail). Highest write volume in the service. | Keep the insert cheap + index-backed; **partition `audit_logs` by `created_at`**; retention policy; alarm on audit-write failures. |
| 5 | **Identity hydration tail** (Case 2) | Search needs doctor names owned by Identity. | Batched `GET /internal/users?ids=` (one call/page), Redis-cached, **2s timeout**; **degrade to placeholder name** — booking never breaks. |
| 6 | **`consultations` table growth** | ~1M rows/yr. | Index-backed queries fine at this tier; **partition by `starts_at`** and add retention for old terminal rows before it grows large. |

## What is Care-specific about its deployment
- **Two ALBs.** A **public** ALB (`/doctors`, `/consultations`, `/patients`, `/records`, `/admin`,
  `/help-articles`, `/api/health`); a separate **`scheme=internal`** ALB for
  `GET /internal/doctors/:userId/summary`, security-group-locked to authorized callers only (back-office /
  the future AI service — Identity does **not** call Care at runtime). Care's instance of the platform
  network-isolation pattern.
- **Care is a client of Identity's internal ALB** — it needs egress to `identity.vcare.internal` for the
  three integration cases (approve/reject, hydrate, suspend). See
  [integration-and-resilience.md](./integration-and-resilience.md).
- **Autoscaling signal is request/concurrency** (not CPU) — Care is read/query-bound, unlike Identity.
- **`btree_gist` extension** is required in migrations (the overlap exclusion constraint, ADR 0002).
- **Object storage (S3), private + encrypted**, holds verification documents and record attachments;
  Care stores only keys and serves **presigned, expiring URLs** — clinical blobs never transit the app
  tier (ADR 0006 file-storage). Bucket lifecycle/retention per clinical policy.
- **Scheduled ECS tasks:** `audit_logs` partition/retention maintenance; `consultations` partition
  maintenance (as it grows). Email notifications are async and never block a booking.
- **Deep `GET /api/health`** verifies Postgres + Redis (fatal) and Identity reachability (non-fatal —
  hydration degrades); ALB uses a shallow liveness. See [observability.md](./observability.md).

## Alerting (what pages a human)
- **Case 3 suspension failures** (must-not-degrade) — retry-to-success + **page**; a rising rate is a
  safety alert.
- **Audit-write failures** — clinical-access integrity; must alert.
- **Booking 409 rate spike** — slot contention / possible client retry storm.
- **Slot-cache miss rate / recompute latency** — the #1 performance signal.
