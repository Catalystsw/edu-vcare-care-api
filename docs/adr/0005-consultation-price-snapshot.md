---
title: "ADR 0005: Snapshot price + currency onto the consultation at booking"
owner: care-team
service: care-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, data-model, money, consultations]
related: [data-model, consultations-lifecycle]
---

# ADR 0005 — Snapshot price + currency onto the consultation at booking

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** care-team

## Context
A consultation's price is read through `consultations.type_id → consultation_types.price`, but
`consultation_types.price` is **mutable** — a doctor can edit a consultation type's price at any time.
With no price captured on the booking, editing the type would **retroactively change the apparent price
of every past consultation** of that type. For a financial/consult record that must reflect what was
agreed **at booking time**, that is incorrect (and a dispute/audit hazard), even though Care itself does
not process payments.

## Decision
Snapshot the money fields onto `consultations` at insert time:

```
consultations
  + price_amount INT NOT NULL        -- minor units, copied from consultation_types.price at booking
  + currency VARCHAR(3) NOT NULL     -- copied from doctor_profiles.currency at booking
  + duration_minutes INT NOT NULL    -- copied from consultation_types.duration_minutes (also fixes ends_at provenance)
```

The booking transaction copies these from the type/profile as they stand at that moment. Later edits to
`consultation_types` do **not** change existing consultations. `consultation_types.price` remains the
source for **new** bookings and for display of the doctor's current offering.

## Consequences
- ➕ A consultation's price/currency/duration are immutable historical facts, correct under later type edits.
- ➕ Consistent with the platform money rule (INT minor units, currency alongside) and with capturing
  agreed terms at booking.
- ➖ Three denormalized columns; they are write-once at booking and never recomputed (by design).

## Alternatives considered
- **Leave price on the mutable type** — simplest, but rewrites financial history on any type edit.
  Rejected.
- **Immutable price-version table for consultation types** — captures history without denormalizing, but
  adds a table + join for every price read; heavier than snapshotting the few fields a consultation needs.
  Rejected for MVP.
