---
title: "ADR 0004: Medical-record amendments as an append-only table"
owner: care-team
service: care-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, data-model, clinical, audit]
related: [data-model, medical-records, security-and-privacy]
---

# ADR 0004 — Medical-record amendments as an append-only table

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** care-team

## Context
Business rule 15 says a medical record is **append-only after 24h** — corrections are attributed,
timestamped **amendments that never overwrite prior clinical text**. But the schema had only
`medical_records` with `uq_medical_records_consultation_id` (one row per consultation): there was
**nowhere to store an amendment**, so the rule had no data backing and an "amendment" would have meant
silently overwriting the clinical fields — exactly what the rule forbids for a clinical-legal document.

## Decision
Keep `medical_records` as the **one authoritative row per completed consultation**, and add an
**append-only** `medical_record_amendments` table:

```
medical_record_amendments
  id BIGSERIAL PK
  public_id UUID DEFAULT gen_random_uuid()
  record_id BIGINT NOT NULL        (fk_medical_record_amendments_record_id → medical_records(id))
  amended_by BIGINT NOT NULL       (Identity user_id of the assigned doctor)
  amendment_reason VARCHAR(500) NOT NULL
  -- snapshot of the changed clinical fields (nullable; only what changed)
  chief_complaint TEXT · examination_notes TEXT · diagnosis_text TEXT
  diagnosis_code VARCHAR(16) · treatment_plan TEXT · follow_up_in_days INT
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  idx_medical_record_amendments_record_id (record_id, created_at)   -- amendment history, newest first
```

- **< 24h:** the assigned doctor edits `medical_records` in place (still one row).
- **≥ 24h:** clinical fields on `medical_records` freeze; a correction is a **new
  `medical_record_amendments` row** (reason required), written by the assigned doctor only, inside the
  edit transaction. `medical_records.is_amended`-style state is derived from the presence of amendment
  rows (or a boolean flag set on amend). Every amendment is audited to `audit_logs`.
- The record's current clinical view = base row + amendments applied in order; prior text is **never
  lost**.

## Consequences
- ➕ Rule 15 now has real schema backing; prior clinical text is preserved immutably.
- ➕ Append-only + inside the edit transaction → the amendment trail cannot silently disagree with the base.
- ➖ Reads that need the "as-amended" view join base + amendments (bounded — amendments are rare).
- ➖ A fourteenth table to migrate and maintain; volume is tiny.

## Alternatives considered
- **Versioned record rows** (drop one-per-consultation, add version/supersedes/is_current) — uniform but
  every read must filter `is_current` and every consumer changes; overkill for the edit frequency. Rejected.
- **Amendment columns in place** (`amended_at`/`amended_by`/`reason`/`is_amended`) — simplest, but
  overwrites prior clinical text; violates "never silent overwrite." Rejected for a clinical-legal doc.
