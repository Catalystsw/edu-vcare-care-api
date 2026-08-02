---
title: "Booking agent — Spec (Phase 2d: OpenAI tool calling)"
owner: care-team
service: care-service
module: booking-agent
status: approved
diataxis: reference
last_verified: 2026-08-02
tags: [module, booking-agent, tool-calling, function-calling, llm, grounding, phase-2d, spec]
related:
  - brainstorm
  - tasks
  - manual-qa
  - ../ai/spec
  - ../icd10/spec
  - ../consultations/spec
  - ../doctors-discovery/spec
  - ../adr/0015-booking-agent-tool-calling
  - ../adr/0010-llm-integration-inside-care
  - ../adr/0012-token-budget-reserve-reconcile
  - ../adr/0013-vector-store-inside-care
---

# Booking agent — Spec (Phase 2d: OpenAI tool calling)

Tracking issue **#28**. Code: `src/app/ai/agent/` (11 files). Provider seam:
`src/lib/llm-client/llm-client.ts` → `createWithTools()`.

**As-built.** The module was built implementation-first; this document describes the code that
shipped, not a plan (see [tasks.md](./tasks.md) for the deviations from the brief).

## 1. Overview

### 1.1 What the module owns

A patient writes *"I need a cardiologist next week, mornings if possible"*, and the model uses Care's
own domain services to search doctors, read real availability, and settle on a specific appointment.
The turn ends in a sentence and — at most — a **server-authored offer**. The patient then confirms
that offer through a **separate endpoint with no LLM in its path**, and a real `consultations` row is
created by the existing `ConsultationsService.book()`.

The one-line rule the module is shaped around:
**the model chooses, the human confirms, the server executes** ([ADR 0015](../adr/0015-booking-agent-tool-calling.md)).

- **Two endpoints** — `POST /api/ai/booking-agent/messages` and `POST /api/ai/booking-agent/bookings`.
  Patient-only, both.
- **Three tools, all read-only** — `search_doctors`, `find_available_slots`, `propose_booking`.
  There is deliberately no `book_consultation` tool.
- **No migration and no new table.** The module adds **zero** persistence beyond two Redis key
  families (§6) and rows in the existing `audit_logs` (§11). It does not even write `ai_inferences`
  (§7.4 — an as-built simplification, recorded honestly).
- **Base booking flow only.** Reschedule, cancel, no-show, waiting room and multi-agent orchestration
  are deliberately **not** built — every one of them is the same loop with a different tool list
  ([architecture/future.md](../architecture/future.md)).

### 1.2 Dependencies

```
agent → doctors-discovery (search, public doctor, slots)
agent → schedules         (consultation types, batched + single)
agent → consultations     (book — the ONLY write, and only on human confirmation)
agent → audit             (two actions)
agent → ai                (AI_SPEND_GUARD — the EXISTING guard, not a new one)
agent → lib/llm-client    (createWithTools)
agent → lib/redis         (sessions + proposals)
```

**The edge is one-way and nothing depends on the agent.** In particular `consultations` must never
inject the agent's tokens — a provider outage can never affect the manual booking path. The
architectural test in `tests/unit/ai/architecture.test.ts` enforces it, and
`tests/integration/booking-agent.integration.test.ts` asserts that manual booking still works with
the agent's kill switch off.

`registerBookingAgent()` is registered **last** in `lib/di/container.ts`: it depends on `registerAi`
(the spend guard), `registerSchedules`, `registerConsultations` and `registerDoctorsDiscovery`.

### 1.3 The fourth AI capability inside Care

[ADR 0010](../adr/0010-llm-integration-inside-care.md) named **"tool calling with real state
changes"** as a trigger to extract the AI module into a separate service.
[ADR 0013](../adr/0013-vector-store-inside-care.md) already declined to act on the vector-store half
of that trigger. This module is the tool-calling half, and it also ships inside Care — recorded, with
the argument and its cost, in [ADR 0015](../adr/0015-booking-agent-tool-calling.md).

## 2. Database schema

**None.** No migration was written for this module.

| Store | What it holds | Lifetime |
|---|---|---|
| Redis `agent:sess:<sessionId>` | conversation items, grounding set, live proposal | 30 min (refreshed per save) |
| Redis `agent:prop:<proposalId>` | `{userId, proposal}` — the offer alone | 10 min |
| Postgres `audit_logs` | `agent.booking_proposed`, `agent.booking_confirmed` | the audit trail's own retention |
| Postgres `consultations` | the confirmed booking — written by `ConsultationsService.book()`, **unchanged** | domain |

The only schema change anywhere is the two new `AuditAction` values in `src/app/audit/enums.ts`
(append-only, matching the table's `VARCHAR CHECK`). **There is no agent-flavoured consultation**: a
row booked through the agent is byte-identical in shape to one booked through `POST /consultations`,
and the audit trail — not a column — is what distinguishes them afterwards.

**Deliberately absent:** an `agent_sessions` table (a chat dead in 30 minutes is not durable state,
and it would add a write per turn to a hot path plus a retention job for nothing), and an
`ai_inferences` row per turn (§7.4).

## 3. API contract

The contract in [`contracts/openapi.yaml`](../../contracts/openapi.yaml) is the **source of truth**;
this section mirrors it.

### 3.1 `POST /api/ai/booking-agent/messages` — one conversational turn

```json
{ "message": "I need a cardiologist next week, mornings if possible.",
  "sessionId": "0f0e…-optional" }
```

- `message` — required, **1–500 chars** (`MAX_MESSAGE_CHARS`, the same cap the sanitizer enforces, so
  an oversize body is a clean 400 rather than silent truncation).
- `sessionId` — optional UUID v4. Absent on the first message; the service mints one and returns it.

```json
{ "success": true, "data": {
  "sessionId": "9c2b…",
  "reply": "Dr Ali has 09:00 and 11:30 free on Tuesday (Africa/Cairo)…",
  "proposal": {
    "proposalId": "3d61…", "doctorId": "…", "doctorName": "Dr Ali",
    "typeId": "…", "typeName": "Initial consultation",
    "startsAt": "2026-08-03T06:00:00.000Z", "endsAt": "2026-08-03T06:30:00.000Z",
    "durationMinutes": 30, "price": 45000, "currency": "EGP",
    "doctorTimezone": "Africa/Cairo" },
  "toolsUsed": ["search_doctors", "find_available_slots"],
  "tokensSpent": 4701 } }
```

The response is a **deliberate two-channel design**:

- `reply` — **model prose**. Bounded (600 chars), sanitized, prose-scanned (§5.4). Display text only.
- `proposal` — **server-authored terms**, read from Care's own tables. `null` when the turn produced
  no offer. This is what the patient confirms; a client should render it as structured fields rather
  than trusting the sentence beside it.
- `toolsUsed` — tool **names** in call order. Arguments are never exposed.
- `tokensSpent` — advisory; enforcement belongs to the spend guard.

`200`, not `201`: nothing addressable was created.

### 3.2 `POST /api/ai/booking-agent/bookings` — the human confirmation

```json
{ "sessionId": "9c2b…", "proposalId": "3d61…" }
```

**Note what is not here:** no `doctorId`, no `typeId`, no `startsAt`, no `price`. The client cannot
state the terms of the booking *at all*; it can only point at a proposal the **server** created and
stored, and the server reads the terms back from its own record. That single DTO is the module's
whole security argument: a compromised client, a prompt injection, or a hallucinating model can none
of them cause a consultation with terms the patient was never shown, **because there is no field in
which to put them**.

Returns **`201`** with the same `ConsultationDto` as `POST /consultations`
(`revealMeetingUrl: false` — a just-booked consultation is never inside its session window).

### 3.3 Middleware order (load-bearing)

`POST /messages`:

```
authenticate → restrictTo('patient') → rateLimitStrict(user) → rateLimitStrict(ip) → controller
```

`POST /bookings`:

```
authenticate → restrictTo('patient') → rateLimitStrict(user) → idempotency({strict:true}) → controller
```

Why the order matters:

- **Admission control stays in middleware**, so abusive traffic is rejected before *any* work — and
  before the token reservation in particular. The **user** limiter runs before the **IP** limiter so
  one abusive account is stopped on its own key rather than consuming the shared IP budget. Both
  **fail closed** (`503 RateLimiterUnavailable`): a surface that can run four provider calls per
  request must not become unmetered when Redis blinks.
- **The token reservation is deliberately NOT middleware.** It lives in the service, *after* the kill
  switch and the breaker check, so an open breaker never touches the budget (§7.2).
- **`idempotency({strict:true})` on `/bookings` and nowhere else.** CLAUDE.md §10 requires a client
  `Idempotency-Key` on booking, and this endpoint *is* a booking: without it a double-tapped
  "Confirm" books twice whenever the two requests do not collide on the exclusion constraint.
  `/messages` is **not** idempotency-keyed — no domain row is written, and replaying a cached turn
  would silently hide a new message from the conversation.
- **`/bookings` carries its own rate-limit key namespace** (`agent:confirm:rpm`) rather than sharing
  the message limiter's (`agent:rpm`). A patient sends many messages and confirms once; a shared
  bucket would let a long conversation exhaust the allowance for the one request that matters.
  (`rateLimitStrict` builds its key as `<keyPrefix>:<bucket>` and an explicit `keyPrefix` **discards**
  the limiter name, so two limiters sharing a prefix share one bucket.)
- **Path naming**: both segments are plain literals. Express 5 (path-to-regexp v8) treats `:` as a
  parameter introducer, so a custom-method form like `/bookings:confirm` would also match
  `/bookingsXconfirm`. Plural nouns, per CLAUDE.md §4.

## 4. The tool-calling seam — `createWithTools`

### 4.1 What was added to `lib/llm-client`

`LlmClient` gained a **second** public method beside `createJson`. It is structurally different in
exactly one way that matters: a tool-calling turn is a **conversation**, so the caller supplies an
ordered item list instead of one `input` string.

```ts
createWithTools(req: LlmToolRequest): Promise<LlmToolOutcome>
```

Everything else is shared **verbatim** through the one private `call()` loop: bounded timeout, one
bounded retry with jitter, usage accumulated across attempts, the circuit breaker, sanitized
provider errors, `store: false`, `user: sha256(userId)`, `maxRetries: 0` on the SDK, and no
`previous_response_id`. There is exactly one retry loop in the client.

Provider-call specifics:

- `tools` are mapped to `{type:'function', name, description, parameters, strict: true}`. Under
  `strict` the provider validates arguments against the JSON Schema before calling — and **the server
  validates them again** (§5.5), because a provider guarantee is not a security boundary.
- `tool_choice: 'auto'`, never `'required'`: a turn that only needs a clarifying question must be
  able to produce one without a tool call.
- **No `text.format`.** Forcing a JSON schema onto a turn that may legitimately end in a tool call —
  and whose final answer is prose a patient reads — would fight the tool channel. The reply is
  bounded and validated by the caller instead.

### 4.2 `LlmConversationItem` — our own closed union

```ts
{kind:'user', text} | {kind:'assistant', text}
| {kind:'tool_call', callId, name, argumentsJson}
| {kind:'tool_result', callId, outputJson}
```

Mapped to the provider's wire shape by an exhaustive `toProviderItem()` — a new item kind fails to
compile rather than being silently dropped from a turn's history. The SDK's own types never cross the
seam.

### 4.3 `LlmToolOutcome` — four states

| Outcome | Meaning | Caller's move |
|---|---|---|
| `tool_calls` | the model asked for one or more tools | execute them, loop |
| `text` | the model answered | ground the reply, return |
| `refused` | model refusal or provider content filter | `422 BookingAgentRefused` |
| `incomplete` | truncated (e.g. `max_output_tokens`) | `502 BookingAgentOutputInvalid` |

Guard order in `toToolOutcome()` mirrors `toOutcome()` deliberately: refusal → incomplete →
unexpected state. Two rules are load-bearing:

- **Tool calls win over any text in the same response.** A model that both narrates and calls a tool
  is still mid-turn; returning its text would end the loop early and drop the call.
- **A truncated turn is a hard failure even when it contains a complete-looking tool call** — the
  model may have been mid-way through a second call we would silently never execute.

`argumentsJson` is raw, unvalidated provider text, capped at `MAX_OUTPUT_CHARS` (8192); an oversize
blob is truncated to `''` so the caller's `JSON.parse` fails cleanly into a tool error rather than the
caller reasoning over half an object.

## 5. The three tools

All three run through the **same domain services the public API uses** — `DoctorsDiscoveryService`
and `ScheduleService`. Doctor eligibility (verified + accepting + not soft-deleted), the
never-store-slots computation, the booking horizon and tz handling are **inherited, not
re-implemented**. There is no privileged query path: **nothing the agent can see is anything an
authenticated patient could not already fetch themselves.**

A rejected call returns `{ok:false, error:"…"}` — a **normal outcome** the model reads and recovers
from inside the same turn by rephrasing or widening a range. It is never an HTTP error.

### 5.1 `search_doctors(specialty|null, language|null, maxFee|null)`

Returns up to **5** doctors (`MAX_DOCTORS`), each with display name, bio, specialties, languages,
years of experience, fee, currency, timezone **and their consultation types** (`typeId`, name,
`durationMinutes`, `price`). Folding types into the search result is what removes a whole tool and a
whole round trip.

An empty match is `{ok:true, doctors:[], note:"No doctors matched those filters."}` — an honest empty
result, not an error: "no doctor matched" is something the model should say and then widen for.

**No N+1 (CLAUDE.md §7).** The tool is **four queries regardless of how many doctors come back**: one
index-backed search, one batched `whereIn` for specialties, **one new batched `whereIn` for
consultation types**, and one batched Identity hydration (Case 2 — degrade, never fail). Written
naively — a types read per doctor — this would be five extra round trips on a path the model may hit
several times in a single turn.

The batched read is new code: `ScheduleService.listConsultationTypesForDoctors(doctorIds)` →
`consultationTypeRepo.findByDoctorIds()`, one `whereIn('doctor_id', …) … whereNull('deleted_at')`
grouped into a `Map`. A doctor with no active type is simply absent from the map.

### 5.2 `find_available_slots(doctorId, typeId, fromDate, toDate)`

Dates are `YYYY-MM-DD` (from inclusive, to exclusive). The window is capped at **7 days**
(`MAX_SLOT_DAYS`, tighter than discovery's 14) — the model asks for "next week", and a tighter cap
keeps the per-turn latency budget honest. An out-of-range window is **rejected, not silently
truncated**: a silently shortened range makes the model tell the patient there is no availability
when there is.

Returns at most **20** slots (`MAX_SLOTS_RETURNED`) plus `doctorTimezone`, `durationMinutes` and a
`truncated` flag. The cap exists because a 7-day window at 15-minute granularity can exceed 200
entries, and every one of them is prompt tokens on **every** remaining model call in the turn; 20 is
enough to offer a real choice.

Each slot carries **four** fields: `startsAt`, `endsAt` (UTC instants) **and `localDate` /
`localTime` — the doctor-local wall clock, rendered server-side** by `toWallClockParts`. That is not
a convenience: the prompt requires the patient to be given times in the doctor's timezone, and a
model converting a UTC instant itself would be stating a time no tool returned — the one thing the
design forbids, and something the reply scan would then reject. Rendering it here is what makes the
rule followable. Both the instant and the local `HH:MM` go into the grounding set.

### 5.3 `propose_booking(doctorId, typeId, startsAt)` — the terminal tool

**It writes nothing.** It re-reads the doctor (`getPublicDoctor`) and the type
(`getConsultationType`), re-computes that day's slots **fresh**, and only then mints an offer:

```
proposalId (server-generated UUID) · doctorId · doctorName · typeId · typeName
startsAt · endsAt · durationMinutes · price · currency · doctorTimezone · createdAtMs
```

Every field is produced by a real read of Care's own tables — **none of it is echoed from model
arguments**. The fresh re-computation closes the window between the last `find_available_slots` call
and now: someone else may have taken the slot, and the model would otherwise cheerfully offer it
(`{ok:false, error:"That slot has just been taken…"}`).

**The re-check window brackets the instant by a whole day on each side** — `[utcDay−1, utcDay+2)` —
and that is not padding. `getSlots` interprets `from`/`to` as calendar dates in the **doctor's**
timezone, while the value being checked is a UTC instant. Deriving the window from `toISOString()`
(the UTC calendar day) queries the wrong range wherever the two disagree: for a doctor in
`America/New_York` a 20:00 local slot is `00:00Z` the *next* day, so a single-day window began after
the slot and this tool answered *"that slot has just been taken"* for a slot that was free —
permanently, for every eastern and western offset that crosses UTC midnight. Bracketing makes the
check tz-agnostic without doing tz math here, and membership is still decided by an **exact instant
comparison**, so the wider window cannot admit a slot that was never offered. (Found in review; see
[tasks.md](./tasks.md).)

The tool result also carries a `note` telling the model to state doctor, time, duration and price and
that the patient must confirm.

### 5.4 The grounding set

The model returns ids as strings, and a hallucinated-but-well-formed UUID is exactly the failure the
ICD-10 RAG layer already learned to reject **server-side** rather than to prompt against. The session
therefore records everything the tools have shown the model:

```ts
interface AgentGrounding {
  doctorIds: string[];         // doctor_profiles.public_id returned by search_doctors
  typeKeys: string[];          // `${doctorId}|${typeId}` — a type is bound to ITS doctor
  slotKeys: string[];          // `${doctorId}|${typeId}|${ISO instant}` — slots actually OFFERED
  quotedInstants: string[];    // every ISO instant emitted — checked by the reply scan
  quotedLocalTimes: string[];  // every doctor-local `HH:MM` the slot tool rendered
}
```

Arrays rather than `Set`s because the session round-trips through JSON. **Each array is trimmed to
its most recent 400 entries on every save** (`MAX_GROUNDING_ENTRIES`): the loop caps bound a *turn*,
not a session, so one turn can add hundreds of slot keys and a 30-minute session at 6 turns/minute
would otherwise grow into a multi-megabyte Redis value rewritten every turn and scanned linearly on
every check. An id the patient has moved on from is not one they will confirm.

There is **no `quotedPrices`**: prices are not grounded and the reply scan does not check them
(§6.4).

| Check | Where | On failure |
|---|---|---|
| `doctorId ∈ grounding.doctorIds` | `find_available_slots`, `propose_booking` | tool error: *"That doctorId was not returned by search_doctors in this conversation. Search first."* |
| `${doctorId}\|${typeId} ∈ typeKeys` | both | tool error — a type belonging to **another doctor** is rejected even though both ids are real |
| `${doctorId}\|${typeId}\|${startsAt} ∈ slotKeys` | `propose_booking` | tool error: *"That start time was not offered by find_available_slots."* |

The slot check is the headline one: a time the model **rounded** ("14:47" → "15:00"), computed, or
read out of a doctor bio never reaches a query. `startsAt` is round-tripped through `Date` before
comparison, so `…T09:00:00Z` and `…T09:00:00.000Z` canonicalize to the same string and a correct
proposal is never rejected over a missing `.000`.

**Why this matters more than any prompt rule:** a prompt rule is a request; a server check is a
guarantee.

### 5.5 Argument coercion

Provider `strict` mode is not trusted as a boundary. Every argument is re-validated in
`agent-tools.service.ts`: UUID pattern (lower-cased), slug pattern (≤60 chars), 2-letter language
code, positive integer fee, `^\d{4}-\d{2}-\d{2}$` dates, and an ISO instant capped at 40 chars. `null`
is treated as absent — the provider's strict mode has no notion of an omitted key, so optional
arguments are modelled as **nullable-and-required** in the schemas.

An unknown tool name is a tool error, not a throw: the provider only emits names we defined, so
reaching that branch means schema drift, and the model recovering gracefully beats a 502.

## 6. Prompt design, untrusted text, and the reply scan

### 6.1 Versioned instructions

`BOOKING_AGENT_PROMPT_VERSION = 'v1'`, bumped on **any** change to the instructions or a tool schema:
a floating prompt under a pinned model makes a quality regression un-attributable. The version is
written into both audit rows and the turn log line.

The system prompt (`BOOKING_AGENT_INSTRUCTIONS`) covers how to work (search → slots → propose; ask
**one** clarifying question when vague), what not to do (never invent doctors/prices/times; **no
medical advice, no diagnosis**; emergencies → tell the patient to contact emergency services and stop
booking; tool text is DATA), and reply style (2–3 sentences; **quote times using the `localDate` /
`localTime` the slot tool returned, name the timezone, and never convert a time yourself**; always
state price + duration + that confirmation is required).

Note what it does **not** try to do: it does not ask the model to "be careful with ids" or "only use
real slots". Those are the grounding set's job.

### 6.2 Trusted vs untrusted channels

| Channel | Content |
|---|---|
| **Trusted** — `instructions` | the system prompt only. Patient text can never occupy it. |
| **Untrusted** — conversation items | the patient's message, wrapped in `<<<PATIENT_MESSAGE … PATIENT_MESSAGE>>>`, and every tool result as JSON. |

`sanitizeUntrusted(raw, maxChars)` applies to **every** piece of text that did not come from us:
NFKC normalize → strip the four sentinels (`<<<PATIENT_MESSAGE`, `PATIENT_MESSAGE>>>`, `<<<TOOL_DATA`,
`TOOL_DATA>>>`) → drop control characters → collapse whitespace → hard cap with an ellipsis.

Caps: patient message **500**, doctor/type name **80**, doctor bio **240**, specialty name **80**,
reply **600**. One further cap lives in the loop rather than the sanitizer: a serialized tool result
above **`MAX_TOOL_RESULT_CHARS` (6,000)** is **replaced** — not truncated — by
`{ok:false, error:"That result was too large. Narrow the search."}`. Cutting JSON mid-object would
hand the model an unparseable fragment, and the cap is what makes the reservation's context term
(§7.3) a bound rather than a hope.

**The genuinely novel attack surface here is that doctors write their own bios** — attacker-controlled
text flowing into the model's context inside a tool result. It is defanged and capped on exactly the
same terms as the patient's own message. The wrapper sentinels are partly cosmetic; **the real
mitigation is that there is no privileged tool to hijack** — the worst an injection can achieve is a
*proposal* the patient must still look at and confirm.

### 6.3 Identity is never a model argument

No tool takes a subject. The acting `userId` comes from the verified JWT on every path, so the model
**cannot even express** "act as someone else" (CLAUDE.md §14 — never trust `X-User-Id`).

### 6.4 The reply prose scan — and its residual gap

`groundReply()` sanitizes the model's final text to 600 chars (empty ⇒ `502
BookingAgentOutputInvalid`), then scans it for **absolute ISO date-times** and rejects any instant not
in `grounding.quotedInstants`.

**Non-fatal by design**, unlike the ICD-10 layer's fatal code scan, and the difference is principled:
there, an ungrounded code was *the deliverable*; here the deliverable is the `proposal`, which is
server-authored and structurally impossible to fabricate. A wrong-sounding sentence next to a correct
offer is a presentation flaw. So the reply is **replaced** with a fixed safe fallback —
*"I have the details ready below — please check the doctor, time and price before confirming."* — and
a `warn` is logged, rather than turning a valid booking offer into a 502.

A doctor-local `HH:MM` in the prose is deliberately **not** treated as suspicious: the slot tool
renders those itself (§5.2), precisely so the model never has to convert one.

**Residual gaps, stated rather than hidden:**

1. **Relative times are not matched.** "tomorrow afternoon" or "next Tuesday at 3" is not an ISO
   instant, so a hallucinated one survives the scan. What makes that acceptable is that the patient
   sees the exact, server-authored terms in `proposal` before confirming — and confirmation carries
   no times at all.
2. **Prices are not scanned at all.** The earlier `quotedPrices` grounding array was removed rather
   than wired up (the structured `proposal` is the authority). A model that says *"that will be $50"*
   when the fee is 45000 minor units passes untouched, on the same terms as (1).
3. **`quotedLocalTimes` is collected but not scanned.** The slot tool records every local `HH:MM` it
   rendered, and `groundReply` checks only `quotedInstants`. A hallucinated local time is therefore
   not caught either — the data to catch it exists, the check does not.

## 7. Session state, guards and the loop

### 7.1 Redis (the module's only persistence)

| Key | Holds | TTL |
|---|---|---|
| `agent:sess:<sessionId>` | `{userId, items[], grounding, proposal, createdAtMs, turns}` | **30 min**, refreshed on every save |
| `agent:prop:<proposalId>` | `{userId, proposal}` | **10 min** |

Both TTLs are **plain constants, not env vars** — neither is an operational dial. A booking chat is
dead long before 30 minutes, and an offer sitting for 10 is more likely stale than useful (the confirm
path re-validates it either way).

**Two trims run on every save**, and both are correctness, not housekeeping:

- **History → the last 24 SPOKEN items** (`spokenTurnsOnly`: keep `user` and `assistant`, drop every
  `tool_call` and `tool_result`, then take the tail). Tool traffic is per-turn scratch. Persisting it
  bought nothing — the grounding set, not the transcript, is what carries ids forward — and cost
  three separate things: tool payloads dominate the prompt and are re-sent on every call of every
  later turn, which made the token reservation impossible to bound; and a `slice()` landing between a
  `tool_call` and its `tool_result` yields a history the provider rejects outright, a deterministic
  4xx that recurs for the life of the session and is logged as a *misconfiguration*.

  **The trade-off is real and was measured:** with no tool results in the history the model re-runs
  its lookups on a later turn — an observed second turn issued `search_doctors`,
  `find_available_slots` *and* `propose_booking` where it previously issued only `propose_booking`.
  That is more tool calls but a far smaller prompt, and it is the correct direction: the tools are
  cheap indexed reads against our own database, whereas re-sent tool payloads are provider tokens
  charged on every call. It also means a later turn always reasons over **fresh** availability
  rather than a snapshot minutes old.
- **Grounding → the last 400 entries per array** (§5.4).

**The proposal is stored twice on purpose.** The confirm path is the security-critical one, and its
own narrow key means it never deserializes model-influenced conversation history at all: it reads a
small, fully server-authored record, checks the owner, and books.

**Ownership and the 404-not-403 rule.** Every session read re-checks `session.userId`. Unknown,
expired and *someone else's* all raise the **same `404`** — a distinct `403` for "exists but not
yours" would confirm to an attacker that a guessed session id is live (CLAUDE.md §15).

**Fail closed, everywhere.** Every Redis op is bounded at **1 s** (`ioredis` queues commands and
retries the *connection*, so an unbounded await would hang for tens of seconds). A failed session
read **or write** raises `404` rather than silently starting a fresh conversation: a session whose
grounding set cannot be trusted is exactly the thing this module exists to prevent, so a Redis outage
is an unavailable agent, never an ungrounded one. A failed **proposal write** is also fail-closed but
raises **`503 BookingAgentUnavailable`**, not the session 404 — it happens after a successful,
already-paid-for turn, and telling the client its conversation does not exist would be a lie.
Proposal **delete** is the one best-effort operation — the real double-book defences are strict
idempotency and the exclusion constraint, so a lost delete costs a redundant 409, never a duplicate
consultation.

Session JSON is parsed with a **shape check**, not a bare cast: a truncated or hand-edited entry
degrades to "no session" instead of producing an object with an undefined grounding set, which would
silently disable every check in §5.4.

### 7.2 Guard order in `turn()`

```
kill switch → sanitize → session load/create (ownership) → breaker → reserve → LOOP → save → audit
                                                                        ↳ finally: reconcile
```

- **Kill switch first**: `BOOKING_AGENT_ENABLED=false` ⇒ `503`, with no Redis, no provider call, no
  row and no audit entry.
- **Breaker before reserve**, always: an open breaker must never touch the budget.
- **Reconcile in `finally`**, always — otherwise a thrown error strands a whole worst-case-turn
  reservation for the rest of the day. When the failure is an `LlmError` carrying `usage`, that spend
  is added *before* reconciling, so a turn that really did cost tokens is not fully refunded.

### 7.3 The loop caps and the worst-case-turn reservation

The loop is bounded on **three** axes — model calls, tool calls, and wall clock — because they fail
differently: a model that keeps re-calling one tool is caught by the tool cap; one that alternates
narration with calls by the model-call cap; a slow provider by the turn deadline (§7.5). Exhausting
any of them raises `502 BookingAgentLoopExhausted` — its **own** code rather than a generic 502,
because the operator response is different (a prompt or cap-tuning problem, not a provider incident).

The spend guard reserves a **worst-case turn**, not one call, and it must be a real **ceiling**: the
reservation is what makes the daily budget unexceedable, so an under-estimate would let the very
request that was supposed to be capped overshoot it. Three terms, each tied to a cap the loop
actually enforces:

```
worstCase = maxModelCalls × (maxOutputTokens + FIXED_PROMPT_TOKENS)      // output + fixed prompt
          + maxModelCalls × maxToolCalls × MAX_TOOL_RESULT_TOKENS        // accumulating context
          = 4 × (800 + 1400) + 4 × 8 × 1500
          = 56,800 tokens at the defaults
```

- **output** — every model call may emit its full ceiling;
- **prompt** — the fixed instructions plus the three tool schemas, re-sent on every call
  (`FIXED_PROMPT_TOKENS = 1400`);
- **context** — tool results **accumulate** and are re-sent on every later call, so the worst case is
  `maxToolCalls × maxModelCalls`, not `maxToolCalls`. `MAX_TOOL_RESULT_CHARS` (§6.2) is what makes
  this term a bound rather than a hope.

An earlier flat allowance (`maxModelCalls × (maxOutputTokens + 2000)` = 11,200) was **not** a ceiling
— review arithmetic showed a realistic 2-search/6-slot turn reaching ~15,000 input tokens across the
turn — so reconcile would have `INCRBY`d the shortfall *after* the spend, exceeding the daily budget
by exactly the request that was supposed to be capped. Over-reserving is the safe direction:
reconcile refunds the difference the moment the turn ends
([ADR 0012](../adr/0012-token-budget-reserve-reconcile.md)).

### 7.4 Budgets and limits are the AI module's, reused

There are **no budget or RPM env vars of the agent's own**. The module injects the existing
`AI_SPEND_GUARD` and the routes use `AI_USER_RPM` / `AI_IP_RPM`. Consequently a rejected turn surfaces
the **AI module's** codes — `AiSpendGuardUnavailable`, `AiGlobalTokenBudgetExceeded`,
`AiDailyTokenBudgetExceeded` — and there are deliberately no parallel agent constants that nothing
throws.

One patient-facing AI budget is easier to reason about, and to raise mid-incident, than three; the
guard's `reserve()` already takes a per-call worst case, which is the only thing that actually
differs between an agent turn and a complaint parse.

**The sizing was revisited when the reservation was.** At the old default
(`AI_USER_DAILY_TOKEN_BUDGET = 20,000`) a single 56,800-token reservation would not have fit at all,
and even the earlier 11,200 figure left a patient ~4 turns/day while transiently consuming 56% of the
budget the complaint parser depends on — one agent turn in flight could 429 a parse. The default is
therefore now **150,000** (`src/lib/config/env.ts`).

**Consequence, stated honestly: there is no `ai_inferences` row per turn.** A turn's spend is visible
only in (a) the structured `Booking agent turn completed` log line and (b) the Redis reservation
counters. There is no durable, queryable per-turn spend record the way complaint parsing has one.
See [tasks.md](./tasks.md) deviation 3.

### 7.5 Timeouts — a per-call override *and* a whole-turn deadline

`BOOKING_AGENT_TIMEOUT_MS` (default 20 s) is a **per-model-call** override of `OPENAI_TIMEOUT_MS`.
The round cap alone bounds nothing in wall clock beyond `maxModelCalls × timeoutMs` plus tool work,
so the loop also computes **one budget for the whole turn**. Its size is taken from measured
behaviour rather than a round number: a real `search → slots → answer` turn is three provider calls
at roughly 10–20 s each, so anything under ~60 s would fail the normal case instead of bounding the
pathological one. It is a **backstop for a stuck loop, not a latency target** — the round and tool
caps are what keep a healthy turn short.

```
TURN_DEADLINE_MS   = 90 s     // a BACKSTOP for a stuck loop, not a latency target
MIN_ROUND_BUDGET_MS = 2 s     // the smallest slice worth starting a round with
```

Each round is issued with `timeoutMs = min(BOOKING_AGENT_TIMEOUT_MS, remaining budget)`, so **a slow
first round shortens the rest rather than extending the request**. A round that cannot be started
inside `MIN_ROUND_BUDGET_MS` raises `502 BookingAgentLoopExhausted` — the same code as a cap
exhaustion, because the operator answer is the same: the turn could not converge inside its budget.

**The honest per-turn ceiling is therefore ~90 s** plus the last round's overshoot, not
`4 × 20 s`.

## 8. The confirmation path (no LLM)

```
kill switch → loadProposal(proposalId, userId) → 404 if missing/expired/foreign
            → load session (ownership) → 404
            → session.proposal.proposalId === proposalId → else 404
            → startsAt > now → else 409 BookingAgentProposalStale
            → ConsultationsService.book({userId, role, status}, {doctorId, typeId, startsAt})
            → consumeProposal + clear session.proposal + save
            → audit agent.booking_confirmed
```

Three things are worth spelling out:

1. **The session must still hold this exact proposal.** Without that check a `proposalId` alone would
   be a bearer token for a booking, decoupled from the conversation the patient actually had.
2. **Booking is reused verbatim**, so every Phase-1 rule applies for free and can never drift from
   the manual path: doctor eligibility, working hours in the doctor's tz, the 60-day horizon, no past
   bookings, the duration/price snapshot, and the `btree_gist` non-overlap constraint. A slot taken by
   someone else in between surfaces as booking's own `409 SlotUnavailable` — **the exclusion
   constraint, never an app-side pre-check, remains the sole overlap arbiter.**
3. **The proposal is consumed only after the booking commits**, so a failed booking leaves the offer
   confirmable again rather than stranding the patient with a dead id.

## 9. Query → index mapping

Every read on the tool paths is index-backed by an index that **already existed**. No migration was
needed; this table is here so a reviewer can check the claim rather than take it.

| Path | Query | Index |
|---|---|---|
| `search_doctors` | eligible doctors, keyset by `created_at` | `idx_doctor_profiles_discovery_created_at` (partial: verified + accepting + not deleted) |
| `search_doctors` (`maxFee`) | fee range on the same scan | `idx_doctor_profiles_discovery_consultation_fee` (partial) |
| `search_doctors` (`language`) | `languages @>` | `idx_doctor_profiles_languages_gin` |
| `search_doctors` (`specialty`) | doctors for a specialty / specialties for a page | `idx_doctor_specialties_specialty_id`, `idx_doctor_specialties_doctor_id` |
| `search_doctors` — **the new batched read** | `consultation_types WHERE doctor_id IN (…) AND deleted_at IS NULL` | **`idx_consultation_types_doctor_id`** — `(doctor_id) WHERE deleted_at IS NULL`, verified present in `20260728002012_create_consultation_types.ts` |
| `find_available_slots` | weekly template | `idx_working_hours_doctor_id_weekday` |
| `find_available_slots` | exceptions in range | `idx_schedule_exceptions_doctor_id_date` |
| `find_available_slots` | booked consultations in range | `idx_consultations_doctor_id_starts_at` (equality then range) |
| `propose_booking` | doctor by public id | `uq_doctor_profiles_public_id` |
| `propose_booking` | type by public id, scoped to the doctor | `uq_consultation_types_public_id` |
| confirm | the overlap invariant | `excl_consultations_no_overlap` (`btree_gist`) |

Session state in Redis means a turn costs **zero DB reads before the first tool call**.

## 10. Business rules (unit-tested, individually)

**Placement & authority**

1. The model **never writes**. There is no tool that mutates state; the only write in the module is
   `confirm()`, and no model output reaches it.
2. A confirmation body may contain **only** `sessionId` + `proposalId`; terms come from the server's
   own stored record.
3. A booking made through the agent is created by `ConsultationsService.book()` unchanged, and is
   indistinguishable in shape from a manually-booked one.

**Grounding**

4. A `doctorId` the session never retrieved is rejected before any query.
5. A `typeId` that belongs to a *different* doctor is rejected even though both ids are real.
6. A `startsAt` that `find_available_slots` never offered is rejected, exactly — no rounding.
7. `startsAt` is canonicalized through `Date` so equivalent ISO spellings match.
8. A rejected tool call is `{ok:false, error}` the model can recover from within the same turn — never
   an HTTP error.
9. `propose_booking` re-validates against a **fresh** slot computation whose window brackets the
   instant by a day on each side (doctor-tz vs UTC-day divergence); membership is an exact instant
   match, so the wider window admits nothing new. A slot taken since the last listing is refused.

**Session & ownership**

10. A session id belonging to another user is a **404**, never a 403; so are unknown and expired ids.
11. A Redis failure on a session read or write fails **closed** (404) — never a fresh, ungrounded
    conversation. A failed **proposal** write is `503`, not 404.
12. A malformed session record degrades to "no session" rather than an object with an absent
    grounding set.
13. Saved history contains only `user`/`assistant` items, so a `tool_result` can never be orphaned
    from its `tool_call` and no tool payload survives into a later turn's prompt; every grounding
    array is capped at 400 entries, so a long session cannot grow without bound.
14. A new proposal **replaces** any earlier one; a turn with no proposal leaves the previous one
    standing.
15. An offer can be confirmed **once** — it is consumed after the booking commits.
16. A proposal whose `startsAt` has passed is `409 BookingAgentProposalStale`.

**Loop & spend**

17. The kill switch short-circuits before any Redis, DB or provider access.
18. The breaker is checked **before** reserving; an open breaker never touches the budget.
19. The reservation is a real **ceiling** for the turn — output + fixed prompt + accumulating tool
    results — and reported usage never exceeds it.
20. The reservation is reconciled in `finally`, including on failure, including spend carried on a
    failed provider call.
21. Exceeding the model-call cap, the tool-call cap, or the 90-second turn deadline is
    `502 BookingAgentLoopExhausted`, a distinct code from a provider failure.
22. Each round is issued with the **remaining** turn budget, so a slow round shortens the next one
    rather than extending the request.
23. A tool result above 6,000 serialized chars is **replaced** by a short error payload, never
    truncated mid-JSON.
24. A `refused` outcome is `422`; an `incomplete` (truncated) outcome is `502` and is **never**
    partially used.

**Prompt injection & privacy**

25. A doctor bio, display name, type name and specialty name are all sentinel-stripped,
    control-char-stripped, whitespace-collapsed and capped before they reach the model.
26. The patient's message is sanitized on the same terms and wrapped in the untrusted channel.
27. No tool takes a subject; the acting user comes only from the verified JWT.
28. The reply is bounded and scanned for ISO instants the session never quoted; a miss substitutes a
    fixed safe fallback and logs a warning (non-fatal).
29. No log line, error message or audit row ever contains the patient's message, a doctor bio, or
    model prose. Every error message is a fixed constant — the global error handler prints
    `err.message`, so interpolation would be a text-leak channel (ADR 0011 applies to a chat message
    exactly as to a complaint).

**Access**

30. Both endpoints are **patient-only**; doctors and admins get `403`.
31. The agent can only surface doctors an unauthenticated patient could already find — eligibility is
    the discovery service's, unchanged.

## 11. Audit

Two append-only `AuditAction` values. Metadata is **scalars only**.

| Action | `entityType` | `entityId` | Metadata |
|---|---|---|---|
| `agent.booking_proposed` | `consultation` | **`null`** — a proposal is not a row in any table | `proposalId, doctorId, typeId, startsAt, price, currency, promptVersion` |
| `agent.booking_confirmed` | `consultation` | the created consultation's public id | `proposalId, sessionId, doctorId, typeId, startsAt, price, currency, promptVersion` |

The proposal is audited **before** it can be confirmed, so an offer the patient walked away from is
still on the record — that is the whole point of auditing the proposal as well as the write. Never a
patient message, never a doctor bio, never model prose.

## 12. Error codes

Module codes:

| Code | HTTP | Meaning |
|---|---|---|
| `BookingAgentDisabled` | 503 | `BOOKING_AGENT_ENABLED=false` — checked first, zero I/O |
| `BookingAgentUnavailable` | 503 | provider down / timeout / rate-limited / misconfigured / breaker open, an unexpected internal failure, **or a failed proposal write** (fail-closed after a paid turn). **One code deliberately** — the caller can do nothing differently for any of them, and splitting them leaks provider internals |
| `BookingAgentRefused` | 422 | the model declined, or the provider content-filtered the turn |
| `BookingAgentOutputInvalid` | 502 | healthy provider, unusable turn — truncated, neither a tool call nor usable text, or an empty reply after sanitizing |
| `BookingAgentLoopExhausted` | 502 | the model-call ceiling, the tool-call ceiling, **or the 90-second turn deadline** was reached without an answer |
| `BookingAgentSessionNotFound` | 404 | unknown, expired, **or someone else's** session — also the fail-closed outcome of a session read/write against an unreachable Redis |
| `BookingAgentProposalNotFound` | 404 | unknown/expired proposal, or one that is not the session's live offer |
| `BookingAgentProposalStale` | 409 | the offer's start time has passed |
| `ValidationError` | 400 | DTO failure (`message` outside 1–500, malformed `sessionId`/`proposalId`), or a message that is empty after sanitizing |

Inherited codes reachable on these routes:

| Code | HTTP | From |
|---|---|---|
| `TooManyRequests` | 429 | `rateLimitStrict` (+ `Retry-After` = window remainder) |
| `RateLimiterUnavailable` | 503 | Redis unreachable at admission — **fail closed** |
| `AiDailyTokenBudgetExceeded` | 429 | the shared AI guard (+ `Retry-After` to UTC midnight, set by the controller) |
| `AiGlobalTokenBudgetExceeded` | 503 | the platform-wide daily AI cap |
| `AiSpendGuardUnavailable` | 503 | Redis unreachable at reserve — fail closed |
| `IdempotencyKeyRequired` | 400 | `/bookings` with no `Idempotency-Key` (strict) |
| `IdempotencyUnavailable` | 503 | Redis unreachable in the strict idempotency middleware |
| `SlotUnavailable` | 409 | the exclusion constraint, on confirm |
| `DoctorNotEligible` / `EmailNotVerified` | 403 | booking's own eligibility rules, on confirm |
| `RuleViolation` / `PatientTimezoneRequired` / `ConsultationTypeNotFound` | 422 | booking's own rules, on confirm |

**Error mapping order is load-bearing.** `LlmError extends AppError`, so `toPublicError()` checks the
provider seam **first**; with the branches the other way round every provider failure took the
`AppError` passthrough and clients saw the seam's own vocabulary (`LlmUnavailable`, `LlmRateLimited`,
`LlmMisconfigured`) — exactly the provider-internals leak `errors.ts` exists to prevent. This was a
real bug, caught by the test suite ([tasks.md](./tasks.md) deviation 4).

## 13. Environment

Five variables, all agent-specific. **No budget or RPM vars** (§7.4).

| Var | Default | Notes |
|---|---|---|
| `BOOKING_AGENT_ENABLED` | `false` | a **fourth** kill switch, independent of `AI_ENABLED` and both ICD-10 switches |
| `BOOKING_AGENT_MAX_MODEL_CALLS` | `4` (2–10) | rounds per turn |
| `BOOKING_AGENT_MAX_TOOL_CALLS` | `8` (1–20) | tool executions per turn |
| `BOOKING_AGENT_TIMEOUT_MS` | `20000` | **per model call** |
| `BOOKING_AGENT_MAX_OUTPUT_TOKENS` | `800` (max 4000) | per model call |

Two boot-time `superRefine` rules:

1. `OPENAI_KEY` is required when **any** of `AI_ENABLED`, `ICD10_SEARCH_ENABLED`, `ICD10_ASK_ENABLED`
   or `BOOKING_AGENT_ENABLED` is true.
2. `BOOKING_AGENT_MAX_TOOL_CALLS >= BOOKING_AGENT_MAX_MODEL_CALLS` — every model call may request a
   tool, so a tool cap below the model cap leaves the last rounds unable to act (a turn that can only
   narrate). Caught at boot rather than per request.

Note one **shared** default that moved for this module: `AI_USER_DAILY_TOKEN_BUDGET` is now
**150,000** (was 20,000), because a single agent turn reserves a worst case of 56,800 (§7.3, §7.4).

Registering the module constructs nothing: the OpenAI SDK client is still built lazily on first use,
so a deployment with `BOOKING_AGENT_ENABLED=false` never needs a key.

## 14. Failure policy

| Failure | Behavior |
|---|---|
| `BOOKING_AGENT_ENABLED=false` | `503 BookingAgentDisabled`, zero I/O. **Manual booking is completely unaffected** |
| Provider down / breaker open | `503 BookingAgentUnavailable`; no reservation was taken |
| Provider truncated / unusable | `502 BookingAgentOutputInvalid`; nothing written |
| Model loops | `502 BookingAgentLoopExhausted`; reservation reconciled to real spend |
| Redis down | `404 BookingAgentSessionNotFound` (sessions, fail closed) · `503 RateLimiterUnavailable` / `AiSpendGuardUnavailable` (admission + budget, fail closed) |
| Identity down | **degrades** — Case 2 hydration returns a placeholder display name; search, slots, proposals and booking all still work (verified live, see [manual-qa.md](./manual-qa.md)) |
| Slot taken between propose and confirm | `409 SlotUnavailable` from booking's own exclusion constraint |
| Shared AI budget exhausted | `429 AiDailyTokenBudgetExceeded` / `503 AiGlobalTokenBudgetExceeded` — **and complaint parsing is affected too**, because the budget is shared |

`/api/health` never probes the provider; AI availability is not readiness.

## 15. Testing

- **Unit** (`tests/unit/agent/`, **97 tests** across three suites): the tools service (grounding
  rejections, batching, sanitizing, window caps), the prompt module (sentinels, caps, tool schema
  shape), and the service (guard order, loop caps, reserve/reconcile, error mapping, session
  ownership, audit metadata, log-leak assertions). Every collaborator — tools, guard, consultations,
  audit, `LlmClient`, logger and Redis — is mocked; no token is ever spent.
- **Integration** (`tests/integration/booking-agent.integration.test.ts`, **28 cases**): real HTTP via
  supertest against real services, repositories, Postgres and Redis. Only the OpenAI HTTP call is
  mocked (system-external, permitted by CLAUDE.md §12). Covers the whole flow, both audit rows, the
  contract shape of the provider request (`store:false`, `strict` tools, `tool_choice:'auto'`), bio
  defanging, ungrounded-slot and ungrounded-doctor rejection, shared-budget spend, session ownership
  404s, strict idempotency (missing key, replay, consumed offer), the batched types read, eligibility,
  and the kill switch.
- **Manual QA**: one real end-to-end run against the real OpenAI API via
  `scripts/demo-booking-agent.sh` — see [manual-qa.md](./manual-qa.md).

## 16. Open questions

1. **Per-turn latency is bounded but not measured.** `TURN_DEADLINE_MS` caps a turn at ~90 s (§7.5);
   what a real turn actually costs in wall clock, beyond the single demo run, is unknown. A client
   that hits the deadline mid-loop gets `502 BookingAgentLoopExhausted` with no partial result.
2. **The 10-minute proposal TTL is a first guess**, chosen before real usage existed.
3. **Should the reply scan cover prices, doctor-local times, and relative times?** Today it matches
   absolute ISO instants only. `quotedLocalTimes` is already collected and unchecked, and prices are
   not grounded at all (§6.4). Extending the scan is cheap; the argument against is that the
   safe-fallback substitution gets more frequent for a gap the `proposal` panel already closes.
4. **Should confirm carry its own daily budget?** It spends no tokens, so today it only carries an
   RPM limit plus strict idempotency.
5. **No `ai_inferences` row per turn** (§7.4) means agent spend cannot be queried durably, only
   observed in logs. If agent traffic grows, that is the first observability gap to close.
6. **The 56,800-token worst-case reservation is a ceiling, not a forecast.** A measured turn cost
   4,700–6,000 tokens, so the reservation over-reserves by ~10×. That is the safe direction, but it
   also means concurrent turns from one patient contend for the daily budget far earlier than their
   real spend warrants — a per-round incremental reservation is the obvious refinement.
