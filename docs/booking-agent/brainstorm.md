---
title: "Booking agent — Brainstorm brief (Phase 2d)"
owner: care-team
service: care-service
module: booking-agent
status: approved
diataxis: explanation
last_verified: 2026-08-02
tags: [module, booking-agent, tool-calling, function-calling, llm, brainstorm, phase-2d]
related: [spec, tasks, ../ai/spec, ../icd10/spec, ../consultations/spec, ../doctors-discovery/spec]
---

# Booking agent — Brainstorm brief (Phase 2d)

The options weighed and settled before the spec. Tracking issue **#28**.

## The ask

A **booking agent** driven by **OpenAI function calling**: a patient describes what they need in
natural language, the model calls our tools to search doctors and read real availability, and the
flow ends in a real consultation row.

Scope is the **base booking flow only** — search → pick a doctor → pick a slot → book.
**Reschedule, cancel, no-show, waiting-room and multi-agent orchestration are deliberately left as
student homework** (`docs/architecture/future.md`). The value of this module is the *pattern*, not
the surface area: every deferred flow is the same loop with a different tool list.

Binding non-functional asks from the brief: **audit logs, limits, prompt-injection defences,
security, scalability (no N+1, indexes present)** — and the code must stay **simple and readable**.

---

## 1. Where it lives — *settled: inside Care, as `src/app/ai/agent/`*

| Option | Verdict |
|---|---|
| A separate AI service (the PRD's Phase-2 plan) | **Rejected for now.** The agent's tools are *Care's own* domain reads and one Care write. Extracting it would mean re-exposing discovery, schedules and booking over an internal HTTP surface and re-implementing eligibility, tz and overlap semantics on the far side — a second place for the booking rules to drift. |
| A new top-level `app/booking-agent/` module | **Rejected.** It would duplicate the LLM plumbing (`lib/llm-client`, spend guard shape, kill switch, sanitizer) that `app/ai/` already owns. |
| **A sub-module of `ai/`, beside `icd10/`** | **Settled.** Exactly the precedent [ADR 0013](../adr/0013-vector-store-inside-care.md) set for ICD-10: its own kill switch, its own budgets, its own routes, sharing one provider client. Lifts out with `ai/` when the extraction happens. |

Consequence: this is the **third** AI capability shipped inside Care. ADR 0010's extraction trigger
gets one more entry, and the new ADR records it honestly rather than pretending the boundary held.

## 2. The core safety question: **may the model book?** — *settled: no*

This is the decision the whole module is shaped around. Booking is a **money-moving, calendar-
occupying, hard-to-reverse write**. Three options:

| Option | Verdict |
|---|---|
| **A — `book_consultation` is a tool.** The model calls it, we execute. | **Rejected.** It makes a hallucination, or a prompt injection hidden in a doctor's own bio, sufficient to create a real appointment. No amount of prompt wording is a control; a prompt rule is a request, not a guarantee (the lesson already learned in the ICD-10 RAG grounding check). |
| **B — read-only tools; the client re-books via `POST /consultations`.** | Rejected as *incomplete*. It works, but it drops the agent's carefully validated terms on the floor and lets the client send a different doctor/time than the one the patient agreed to. Nothing ties the confirmation to what was proposed. |
| **C — the model *proposes*; a human confirms; the server executes.** | **Settled.** `propose_booking` is a tool that **writes nothing**. The server validates the proposal against real data, stores it server-side under a `proposalId`, and returns the exact terms. A separate authenticated, strictly-idempotent endpoint takes `{sessionId, proposalId}` and calls the *existing* `ConsultationsService.book()`. **No LLM is in the write path at all.** |

The one-line rule the module teaches: **the model chooses, the human confirms, the server executes.**

A useful corollary — because the write reuses `ConsultationsService.book()` verbatim, every Phase-1
booking rule (eligibility, working hours, horizon, past, the `btree_gist` non-overlap constraint,
the duration/price snapshot) applies to an agent booking *for free* and can never drift from the
manual path.

## 3. Tool set — *settled: three read-only tools*

Fewer tools is cheaper (each definition costs prompt tokens on every turn), fewer round trips, and
far easier to read.

| Tool | Returns | Why it exists |
|---|---|---|
| `search_doctors(specialty?, language?, maxFee?, limit?)` | up to 5 eligible doctors, each **with** specialties, display name, fee, tz **and their consultation types** | One call gives the model everything it needs to talk about a doctor *and* to name a `typeId` later. Folding types into the search result is what removes a whole tool and a whole round trip. |
| `find_available_slots(doctorId, typeId, fromDate, toDate)` | real computed slots (UTC instants + doctor-tz wall clock) | Reuses the never-store-slots computation ([ADR 0001](../adr/)). The model must never invent a time. |
| `propose_booking(doctorId, typeId, startsAt)` | a validated `proposalId` + the exact terms, **or a rejection reason** | The terminal tool. Re-runs the real eligibility/time guards so a proposal the patient sees is one that would actually succeed. Writes nothing. |

Rejected additions: `list_consultation_types` (folded into search — see the N+1 note below);
`get_doctor_detail` (search already returns it); anything about reschedule/cancel (homework).

## 4. Grounding — *settled: server-side, mirroring the ICD-10 RAG check*

The model returns ids as strings. A hallucinated-but-well-formed UUID is the exact failure the
ICD-10 layer already learned to reject server-side rather than to prompt against.

- Every `doctorId`/`typeId` the model passes to a later tool must be one **this session actually
  retrieved**. The session keeps a *grounding set* of the ids handed to the model; an id outside it
  is a tool error the model sees, not a database lookup.
- `startsAt` must be a slot the session actually *offered* — not merely a parseable ISO instant.
  A time the model rounded to "3pm" is rejected rather than silently booked.
- The proposal is re-validated at confirm time too, because the world moves: a slot free at
  proposal time can be taken 40 seconds later, and the exclusion constraint is still the arbiter.

## 5. Prompt injection — *settled: treat every tool result as untrusted data*

The novel attack surface here is that **doctors write their own bios**. A bio is attacker-controlled
text that flows into the model's context inside a tool result. The defences, in order:

1. **Untrusted text is data, never instructions.** Tool results go back as JSON, sentinel-stripped
   and length-capped per field. The system prompt states plainly that tool output is data.
2. **User text is sanitized** the same way the complaint parser and the ICD-10 ask path already do:
   NFKC, sentinel strip, whitespace collapse, hard char cap.
3. **There is no privileged tool to hijack.** The worst an injection can achieve is a *proposal* the
   patient must still look at and confirm. This is the real mitigation; the rest is defence in depth.
4. **Identity is never a model argument.** The acting `userId` comes from the verified JWT on every
   path, including the confirm endpoint (CLAUDE.md §14 — never trust `X-User-Id`).
5. **Bounded loop.** A hard cap on tool-call rounds per turn and on tool calls per session; a model
   stuck in a loop burns a bounded number of tokens and then gets a clean error.

## 6. Conversation state — *settled: Redis, server-side, short TTL*

| Option | Verdict |
|---|---|
| Client sends the full history each turn | **Rejected.** The client could rewrite prior tool results — which would defeat the grounding set entirely — and the request body becomes unbounded. |
| A `agent_sessions` table | Rejected. A chat that is dead in 30 minutes is not durable state; it would add a write per turn to the hot path and a retention job for nothing. |
| **Redis, keyed by `sessionId`, bound to `userId`, ~30 min TTL** | **Settled.** Holds the trimmed message history, the grounding set, and any live proposal. A session id belonging to another user resolves to **404, not 403** (CLAUDE.md §15 — no existence leak). Redis down ⇒ the turn fails closed; an unmetered, ungrounded agent is worse than an unavailable one. |

Spend and outcome per turn still land in the **existing `ai_inferences` table** — one append-only
migration extending its `kind` CHECK, no new spend table. The complaint-text rule
([ADR 0011](../adr/0011-no-raw-complaint-text-at-rest.md)) holds: the *message text is never
persisted*, only its `sha256` and char count.

## 7. Scalability — *settled: batch everything the tools touch*

`search_doctors` is the N+1 trap: five doctors × (specialties + types + name) is fifteen queries if
written naively, and it runs on *every* turn the model searches.

- One search query (existing index-backed `searchDoctors`), one batched `whereIn` for specialties
  (exists), **one new batched `whereIn` for consultation types**, one batched Identity hydration
  (Case 2 — degrade, never fail).
- `idx_consultation_types_doctor_id ... WHERE deleted_at IS NULL` already exists and covers the new
  batched read — verified, not assumed. No new index is needed for the tool paths; the spec must
  state the query → index mapping for each one so a reviewer can check it.
- `find_available_slots` is capped to a **7-day** window (below discovery's 14) — the model asks for
  "next week", and a tighter cap keeps the per-turn latency budget honest.
- Session state in Redis means a turn costs **zero** DB reads before the first tool call.

## 8. Guards — *settled: the ICD-10 ask shape, retuned*

Own kill switch (`BOOKING_AGENT_ENABLED`, default off). Own per-user/global daily **token** budgets
via reserve → reconcile ([ADR 0012](../adr/0012-token-budget-reserve-reconcile.md)) — a multi-round
tool loop can spend several model calls per HTTP request, so the reservation must cover the *worst
case turn*, not one call. Own user+IP rate limits, fail-closed. Breaker checked **before** reserving,
so an open breaker never touches the budget. `restrictTo('patient')`. Strict idempotency on the
confirm endpoint only (CLAUDE.md §10).

## 9. Audit — *settled: proposals and bookings, both*

Two new `AuditAction` values (append-only): `agent.booking_proposed` and `agent.booking_confirmed`.
Metadata is **scalars only** — ids, session id, token counts, the input fingerprint. Never the
patient's message, never a doctor bio, never model prose. An agent-created consultation must be
distinguishable from a manually-booked one after the fact; that is the whole point of auditing the
proposal as well as the write.

---

## Open questions for the spec

1. **Turn latency budget.** A turn can be up to N model calls plus tool work. The ICD-10 ask path
   measured a real 18s single call. What is the honest per-turn ceiling, and what does the client
   see when it is hit mid-loop?
2. **Proposal TTL vs. slot reality.** How long may a proposal stay confirmable before it is more
   likely stale than useful?
3. **Does the confirm endpoint need its own rate limit**, or is booking's existing protection plus
   strict idempotency enough?
4. **Reply text is model prose shown to a patient.** It is bounded and sanitized — but should it
   also be scanned for anything that looks like a time or a price the tools never returned, the way
   the ICD-10 layer scans prose for codes?
