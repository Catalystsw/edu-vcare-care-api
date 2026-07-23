---
title: Care Service — Observability
owner: care-team
service: care-service
status: stable
diataxis: how-to
last_verified: 2026-07-23
tags: [architecture, observability, logging, health, how-to]
related: [security-and-privacy, integration-and-resilience, runbook]
---

# Observability

How the service is made legible in production. Rules trace to CLAUDE.md §8, §15.

## 1. Structured logging
Logs are **structured JSON** via the custom `Logger` (single line per event). Every log line carries
`level`, `message`, `timestamp`, and — when present — `correlationId`; errors include the stack.

**Never log clinical data, diagnoses, notes, or PII** (§8, §15). Clinical access is recorded in
`audit_logs`, not the log stream. When you need to reference clinical data in a log, log the
**id/context only** (e.g. `recordId`, `consultationId`), never the content.

## 2. Correlation propagation
Each request gets a `correlationId` (from `X-CorrelationId`/`X-Correlation-Id` if present, else
generated). It is:
- attached to `req.correlationId` and echoed on the response header,
- included in every log line for the request,
- **propagated on outbound calls to Identity**, so a single id traces a request across Care and
  Identity,
- returned to clients inside the error envelope (`error.correlationId`) for support correlation.

## 3. Health checks
`GET /api/health` verifies:
- **PostgreSQL** connectivity — **fatal** (503 if down),
- **Redis** connectivity — **fatal** (503 if down),
- **Identity** reachability — **non-fatal** (reported but does not fail health; hydration degrades
  gracefully, [integration-and-resilience.md](./integration-and-resilience.md)).

Response: `200 {status:"ok", ...}` when core deps are up; `503 {status:"degraded"|"unhealthy", ...}`
otherwise, naming which dependency is down. On-call actions live in the
[runbook](../runbook.md).

## 4. What to watch (hot paths)
- **Search latency** against the < 400ms budget; **slot computation** against < 300ms.
- **Identity call outcomes** — timeout/retry rates for hydration (Case 2) and suspension (Case 3);
  a rising Case-3 failure rate is a **safety alert**, not a cosmetic one.
- **Booking outcomes** — `409 SlotUnavailable` rate (exclusion-constraint conflicts) as a signal of
  contention.
- **Audit write failures** — because a failed audit write fails the clinical access, these surface as
  request errors and must be alerted.
