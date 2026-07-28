---
title: Help — Brainstorm (pointer)
owner: care-team
service: care-service
module: help
status: approved
diataxis: explanation
last_verified: 2026-07-28
tags: [module, help, brainstorm, pointer]
related: [spec, phase-1, data-model]
---

# Help — Brainstorm

The **help content** module (US5): a small, admin-curated library of `help_articles` (FAQ / how-to
content) segmented by `audience` (`patient` | `doctor`) and `category`. Public read surfaces **only
published** articles; admins create, edit, publish/unpublish, and (soft-)delete. This module carries no
separate brainstorm — intent, scope, and the **locked** product decisions live in the Phase-1 PRD; read
it first:

- **[`../prd/phase-1.md`](../prd/phase-1.md)** — US5 (Medical Records, Help & Internal). Decisions **#6**
  (`sortBy` allow-list — index-backed, injection-safe), **#8** (external addressing by `public_id` UUID)
  apply directly here.
- **[`../architecture/data-model.md`](../architecture/data-model.md)** — the `help_articles` table
  (source for the schema section of the spec).
- **[`../../contracts/openapi.yaml`](../../contracts/openapi.yaml)** — tag `help` (source of truth for the
  HTTP contract).

Key traits: **independent module** (no FKs, no cross-service Identity calls, no clinical data);
admin-only writes (`restrictTo('admin')`, deny-by-default); public reads are unauthenticated and gated to
`is_published = true`; all lists cursor-paginated + filterable (`audience`, `category`).

A few genuinely-undecided points (contract gaps) are carried into [`spec.md`](./spec.md) §8 (Open
questions) rather than invented here — notably admin visibility of **unpublished** articles (no
authenticated detail/list endpoint exists in the contract) and whether the contract should advertise the
`sortBy`/`sortOrder` and `Idempotency-Key` parameters it currently omits on the `help` operations. The
contract wins on any conflict.
