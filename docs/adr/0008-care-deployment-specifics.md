---
title: "ADR 0008: Care deployment specifics"
owner: care-team
service: care-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, deployment, ecs, service-scope]
related: [operations, capacity, integration-and-resilience]
---

# ADR 0008 — Care deployment specifics

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** care-team
- **Service-scope.** Care **adopts the platform ECS + ALB convention** —
  [hub ADR 0006](../../../vcare-hub/adr/0006-platform-deployment-ecs-alb.md). This ADR records only what
  is **specific to Care's** deployment.

## Context
The platform runs on ECS Fargate + ALB with per-service autoscaling and network-isolated `/internal/*`
(hub ADR 0006). Care's specifics follow from **its** shape — a read/query-bound marketplace that stores
clinical files and is the **client** of Identity's internal surface.

## Decision (Care-specific)
- **Two ALBs.** A **public** ALB (`/doctors`, `/consultations`, `/patients`, `/records`, `/admin`,
  `/help-articles`, `/api/health`); a separate **`scheme=internal`** ALB for
  `GET /internal/doctors/:userId/summary`, security-group-locked to authorized callers (back-office / the
  future AI service — Identity does not call Care at runtime).
- **Egress to Identity's internal ALB** (`identity.vcare.internal`) for the three integration cases.
- **Autoscale on request/concurrency**, not CPU (Care is read/query-bound).
- **`btree_gist` extension** in migrations (overlap exclusion constraint, ADR 0002).
- **Private, encrypted object storage (S3)** for verification documents + record attachments; Care stores
  only keys and serves presigned expiring URLs (ADR 0006); bucket lifecycle/retention per clinical policy;
  an orphaned-key sweep for minted-but-unused upload URLs.
- **RDS Multi-AZ + read replica** — search/slot reads to the replica; **PgBouncer** per the platform
  convention. **ElastiCache Redis** Multi-AZ for idempotency + availability cache + hydration cache.
- **Scheduled ECS tasks:** `audit_logs` partition/retention maintenance; `consultations` partition
  maintenance as it grows.
- **Deep `GET /api/health`** (Postgres + Redis fatal, Identity non-fatal); shallow ALB liveness.

## Consequences
- ➕ `/internal` isolation + Identity egress are Care's instance of the platform network model.
- ➕ Request-based autoscaling matches Care's real load; clinical blobs stay off the app tier.
- ➖ Object storage + its lifecycle/orphan sweep is Care-specific infra to run and monitor.

## Alternatives considered
- **Single ALB with path rules for `/internal`** — simpler, but exposes the internal summary on the
  internet-facing LB. Rejected in favor of a separate internal ALB.
