---
title: Specialties — Brainstorm (pointer)
owner: care-team
service: care-service
module: specialties
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [module, specialties, brainstorm, pointer]
related: [spec, phase-1, data-model]
---

# Specialties — Brainstorm

This module carries no separate brainstorm. Intent, scope, and the **locked** product decisions live in
the Phase-1 PRD — read it first:

- **[`../prd/phase-1.md`](../prd/phase-1.md)** — US1 (Catalog & Doctor Onboarding); decisions **#6**
  (`sortBy` allow-list) and **#8** (external addressing by `public_id` UUID) apply directly here.
- **[`../architecture/data-model.md`](../architecture/data-model.md)** — the `specialties` and
  `doctor_specialties` tables (source for the schema section of the spec).
- **[`../../contracts/openapi.yaml`](../../contracts/openapi.yaml)** — tag `specialties` (source of truth
  for the HTTP contract).

No blocking open questions: decisions are resolved for the course build. See
[`spec.md`](./spec.md) for the implementation-ready specification.
