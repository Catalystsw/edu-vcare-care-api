---
title: Identity Client — Brainstorm
owner: care-team
service: care-service
module: identity-client
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [module, identity-client, lib, cross-service, us2, us3]
related: [spec, phase-1, cross-service-integration]
---

# Identity Client — Brainstorm (pointer)

`lib/identity-client` is **not** an app module — it is the single, resilient seam through which Care makes
every call across the service boundary to Identity's network-isolated `/internal/*` surface. It carries the
service-token (client-credentials) flow and encodes the **three integration cases with their opposite
failure policies**.

The intent, the three cases, and the resolved product decisions already live in the PRD — this brainstorm
does not restate them:

- **Cases + failure policies + service-token flow** → [`docs/prd/phase-1.md`](../prd/phase-1.md) §"The three
  integration cases" and the delivery note.
- **Binding playbook** (trust model, token flow, batching, timeouts/retries, never-trust-`X-User-Id`) →
  the `cross-service-integration` skill (binding).
- **Platform-altitude context** (landscape, data-ownership, cross-service ADRs) → the hub
  ([`../vcare-hub`](../../../vcare-hub)); this component is Care-scoped and links up.

Who depends on it: **US2** (admin approve/reject = Case 1; suspend = Case 3) and **US3** (discovery batch
hydration = Case 2), and later US4 lists reuse Case 2 hydration.

The design is fixed in [`spec.md`](./spec.md); the shapes it CALLS are frozen by
[`../../../vcare-identity-api/contracts/openapi.yaml`](../../../vcare-identity-api/contracts/openapi.yaml)
(`POST /internal/auth/token`, `GET /internal/users?ids=`, `PATCH /internal/users/:id/status`) — the
contract wins on any conflict.
