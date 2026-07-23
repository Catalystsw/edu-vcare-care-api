---
title: "ADR 0002: Enforce no-overlap with a btree_gist exclusion constraint"
owner: care-team
service: care-service
status: accepted
date: 2026-07-23
diataxis: explanation
last_verified: 2026-07-23
tags: [adr, decision, consultations, concurrency, database]
related: [data-model, scheduling-and-slots]
---

# ADR 0002 — Enforce no-overlap with a `btree_gist` exclusion constraint

- **Status:** Accepted • **Date:** 2026-07-23 • **Deciders:** care-team

## Context
A doctor must **never** have two overlapping consultations. Because availability is computed, not
stored ([ADR 0001](./0001-slots-computed-not-stored.md)), there is no unique slot row to lock. The
naive guard — "SELECT overlapping rows; if none, INSERT" — **races**: two concurrent bookings both
read an empty overlap set and both insert. Application-level checks cannot make this atomic across
connections.

## Decision
Make non-overlap a **database invariant** on `consultations` using a PostgreSQL **`btree_gist`
exclusion constraint**, scoped to active states:

```sql
ALTER TABLE consultations
  ADD CONSTRAINT excl_consultations_no_overlap
  EXCLUDE USING gist (
    doctor_id WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  )
  WHERE (status IN ('booked','waiting','in_progress'));
```

The `btree_gist` extension lets us mix an equality operator (`doctor_id WITH =`) with a range-overlap
operator (`tstzrange(...) WITH &&`) in one GiST exclusion constraint. The partial `WHERE` scopes it
to **active** consultations, so a `cancelled`/`no_show`/`completed` row never blocks a new booking in
the same window. Booking runs in a transaction; a conflicting concurrent insert raises `23P01`, which
the service maps to **`409 SlotUnavailable`**.

## Consequences
- ➕ **Correct under concurrency by construction** — exactly one of two racing bookings can commit;
  the database, not the app, is the arbiter of non-overlap.
- ➕ Pairs with idempotency: the `strict` `Idempotency-Key` stops *duplicate submits*, the constraint
  stops *distinct concurrent* bookings — together, no double-book (CLAUDE.md §13.1, §13.5).
- ➖ Requires the **`btree_gist`** extension in every environment (migration does
  `CREATE EXTENSION IF NOT EXISTS btree_gist;`) — a deployment/runbook note.
- ➖ The booking service must catch `23P01` specifically and translate it to `409`, not surface a raw
  DB error.
- ⚠️ The constraint predicate and the app's notion of "active" states must stay in lockstep; changing
  the lifecycle states means revisiting the `WHERE` clause.

## Alternatives considered
- **App-level check-then-insert** — races under concurrency; can double-book. Rejected.
- **`SELECT … FOR UPDATE` / advisory locks per doctor+window** — serializes bookings and adds lock
  bookkeeping the exclusion constraint gives for free; still app-managed. Rejected.
