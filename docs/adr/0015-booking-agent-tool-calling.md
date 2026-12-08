---
title: "ADR 0015: The booking agent proposes, the human confirms, the server executes — `book_consultation` is not a tool"
owner: care-team
service: care-service
status: accepted
date: 2026-08-02
diataxis: explanation
last_verified: 2026-08-02
tags: [adr, decision, ai, tool-calling, function-calling, booking-agent, grounding, phase-2d, deviation]
related:
  - 0010-llm-integration-inside-care
  - 0013-vector-store-inside-care
  - 0012-token-budget-reserve-reconcile
  - ../booking-agent/spec
  - ../architecture/future
---

# ADR 0015 — The booking agent proposes, the human confirms, the server executes

- **Status:** Accepted • **Date:** 2026-08-02 • **Deciders:** care-team + the user (project owner)

## Context

Phase 2d is a conversational booking agent driven by **OpenAI function calling**: the patient
describes what they need, the model calls Care's tools to search doctors and read real availability,
and the flow ends in a real `consultations` row.

Booking is a **money-moving, calendar-occupying, hard-to-reverse write**. It is also the platform's
single most contended invariant — a doctor may never be double-booked, enforced by a `btree_gist`
exclusion constraint ([ADR 0002](./0002-overlap-exclusion-constraint.md)) precisely because an
app-level check races.

So the question this ADR answers is not "how do we do tool calling"; it is **may the model write?**

Two facts frame it:

- **Doctors write their own biographies.** A bio is attacker-controlled text that flows into the
  model's context inside a tool result. This is the one genuinely novel injection surface the module
  adds, and it exists whatever we decide about writes.
- **The ICD-10 RAG layer already paid for this lesson** ([ADR 0013](./0013-vector-store-inside-care.md)):
  a prompt rule is a *request*; a server-side check is a *guarantee*. A hallucinated-but-well-formed
  identifier is caught by the second and not by the first.

## Decision

**`book_consultation` is deliberately NOT a tool.**

The agent has **three read-only tools** — `search_doctors`, `find_available_slots`,
`propose_booking` — and none of them writes a row. `propose_booking` is terminal: it re-reads the
doctor and the type, re-computes that day's slots fresh, and returns a **server-authored offer**
stored in Redis under a server-generated `proposalId`.

The write lives in a **separate authenticated endpoint**, `POST /ai/booking-agent/bookings`, which
takes `{sessionId, proposalId}` and nothing else, reads the terms back from its own stored record,
and calls the **existing** `ConsultationsService.book()`. **No LLM is in that path at all.**

Two server-side mechanisms make this more than a convention:

1. **The grounding set.** Every `doctorId`, `${doctorId}|${typeId}` pair and
   `${doctorId}|${typeId}|${instant}` the tools hand to the model is recorded in the session. Anything
   outside that set is a tool error *before* it can reach a query — including a time the model
   rounded from a real slot.
2. **The confirmation DTO has no room for terms.** There is no `doctorId`, no `startsAt`, no `price`
   field. A compromised client, an injected instruction, or a hallucinating model cannot create a
   consultation on terms the patient was never shown, **because there is no field in which to put
   them.**

## Alternatives considered

- **A — `book_consultation` is a tool; the model calls it, we execute.** *Rejected.* It makes a
  hallucination, or a prompt injection hidden in a doctor's own bio, **sufficient** to create a real
  appointment. No prompt wording is a control here. This is the option most tutorials pick, and it is
  the one this module exists to argue against.
- **B — read-only tools; the client re-books via `POST /consultations`.** *Rejected as incomplete.*
  It is safe from the model's perspective but drops the agent's validated terms on the floor: nothing
  ties the client's booking request to what the patient actually agreed to, so the client may send a
  different doctor or time. It also duplicates the flow the patient just walked through.
- **C — the model proposes, a human confirms, the server executes.** **Chosen.** It keeps every
  capability of A (the model still drives discovery and settles the terms) while reducing the worst
  case of a total prompt-injection compromise to *"the patient is shown an offer they must look at
  and confirm"*.
- **A separate `agent_sessions` table instead of Redis.** *Rejected.* A chat dead in 30 minutes is
  not durable state; it would add a write per turn to a hot path and a retention job for nothing.
  Redis, keyed by `sessionId` and bound to `userId`, fails **closed**.
- **Client-supplied conversation history.** *Rejected outright.* The client could rewrite prior tool
  results, which would defeat the grounding set entirely — and the request body becomes unbounded.
- **Its own spend guard, budgets and RPM limits** (the ICD-10 pattern). *Rejected during the build.*
  The shared `AI_SPEND_GUARD` plus `AI_USER_RPM`/`AI_IP_RPM` is reused, with the reservation sized to
  a worst-case *turn* rather than a call. One patient-facing AI budget is easier to reason about — and
  to raise during an incident — than three. The cost is recorded under Consequences.

## Consequences

- ➕ **The worst case of a successful prompt injection is a bad suggestion, not a booking.** That is
  the whole point, and it is a property of the architecture rather than of the prompt text.
- ➕ **Every Phase-1 booking rule applies for free and can never drift.** Because `confirm()` reuses
  `ConsultationsService.book()` verbatim, eligibility, working hours in the doctor's tz, the 60-day
  horizon, the no-past rule, the duration/price snapshot and the exclusion constraint all govern an
  agent booking identically to a manual one. There is **no agent-flavoured consultation.**
- ➕ **No migration and no new table.** The module's entire persistence footprint is two Redis key
  families and two `audit_logs` actions.
- ➕ **The pattern generalizes.** Reschedule, cancel and no-show are the same loop with a different
  tool list — which is exactly why they are left as exercises rather than built.
- ➖ **A second round trip for the patient.** Confirming is a real extra step. Accepted deliberately:
  the confirmation *is* the control.
- ➖ **A turn costs several model calls.** Measured live: 4,701 tokens for a search+slots turn and
  6,030 for a proposal turn. The guard must reserve a **worst-case turn** — output plus the fixed
  prompt on every call plus the tool results that accumulate and are re-sent
  (`maxModelCalls × (maxOutputTokens + 1400) + maxModelCalls × maxToolCalls × 2000` = **72,800** at
  the defaults). It over-reserves by ~12× against a measured turn, which is the safe direction
  ([ADR 0012](./0012-token-budget-reserve-reconcile.md)) but forced the shared
  `AI_USER_DAILY_TOKEN_BUDGET` default up from 20,000 to 150,000.
- ➖ **The agent shares complaint parsing's daily AI budget.** Exhausting it takes *both* surfaces
  down, unlike the ICD-10 surfaces which own their counters. Simplicity was chosen over isolation;
  if agent traffic grows, splitting the counters is the first lever.
- ➖ **No per-turn `ai_inferences` row.** Agent spend is observable only in the structured log line
  and the shared Redis counters — a real observability regression against the Phase-2a precedent,
  recorded in [booking-agent/tasks.md](../booking-agent/tasks.md) deviation 3.
- ➖ **This is the FOURTH AI capability shipped inside Care**, and the **second time ADR 0010's stated
  extraction trigger has fired without being acted on.** ADR 0010 named *"a vector store … **or tool
  calling with real state changes**"*; [ADR 0013](./0013-vector-store-inside-care.md) declined the
  first half, and this ADR declines the second — with a real state change, no less. The honest
  reading is that the extraction bar has moved twice, and each deferral makes the next easier. It is
  recorded here so that is visible rather than forgotten.

## What the grounding set actually buys

Worth stating precisely, because it is easy to over- or under-claim:

- **It buys:** a hallucinated UUID cannot reach a query. A `typeId` belonging to another doctor
  cannot be proposed. A time the model *rounded* from a real slot — "14:47" to "15:00" — is refused
  rather than booked. An instant read out of an injected bio is refused. None of this depends on the
  model behaving.
- **It does not buy:** protection against the model recommending a *real but unsuitable* doctor, or
  narrating a plausible-sounding relative time ("tomorrow afternoon") that no tool returned — the
  reply scan matches absolute ISO instants only, and is non-fatal. What closes that gap is the
  `proposal` panel: the patient confirms **server-authored terms**, never the sentence beside them.
- **It is not the last line of defence either.** The slot is re-validated at proposal time *and*
  the exclusion constraint arbitrates at confirm time, because the world moves: a slot free at
  proposal time can be taken forty seconds later.

## The extraction path (unchanged, plus one step)

ADR 0010's steps and ADR 0013's fifth still hold. Phase 2d adds a sixth, and it is genuinely harder
than the ICD-10 one, which is the point:

6. Moving `src/app/ai/agent/**` out means re-exposing **discovery, schedules and booking** over an
   internal HTTP surface and giving the AI service a privileged, authenticated write path into Care.
   The tools are Care's own domain reads plus one Care write — which is why extracting *this*
   capability, unlike ICD-10, would genuinely exercise the reasons the service boundary exists.

**The next trigger** is therefore either of: a capability needing Care's own data in the vector store
(help RAG, pre-consult summarization), or **this module growing** — a second agent, the deferred
reschedule/cancel tools, or an orchestration layer over several agents.
