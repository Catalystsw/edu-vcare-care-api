---
title: "Booking agent — Manual QA (Phase 2d)"
owner: care-team
service: care-service
module: booking-agent
status: complete
diataxis: how-to
last_verified: 2026-08-02
tags: [module, booking-agent, manual-qa, curl, tool-calling, phase-2d]
related: [spec, tasks, ../adr/0015-booking-agent-tool-calling]
---

# Booking agent — Manual QA (Phase 2d)

What was actually run, on **2026-08-02**, against a real stack — Postgres (`pgvector/pgvector:pg16`),
Redis 7, and the **real OpenAI API** — via `scripts/demo-booking-agent.sh`.

> **This run predates the review-fix pass of the same day.** The flow, the audit rows and the token
> counts below are exactly what happened; the code has since gained a 90-second turn deadline, a
> bracketed slot re-check window, whole-turn history trimming, a bounded tool result and a larger
> (56,800-token) worst-case reservation — see [tasks.md](./tasks.md) "Review pass". None of those
> changes the outcome recorded here, and none of them has been re-verified by hand.

> **Scope, stated up front: this was ONE happy-path run.** Two turns and one confirmation. The
> guards, RBAC denials, session-ownership 404s, idempotency replays and prompt-injection defences
> were **not** exercised by curl here — they are covered by the **28 integration cases** in
> `tests/integration/booking-agent.integration.test.ts` and by the 97 unit tests. Nothing below
> should be read as broader curl coverage than it is.

## How to reproduce

```bash
OPENAI_KEY=sk-... ./scripts/demo-booking-agent.sh
```

The script is self-contained and touches nothing you already have. It:

1. starts throwaway Postgres (`:55532`) and Redis (`:56479`) containers;
2. mints a throwaway RS256 keypair and hands the public half to the server (Care **validates** user
   JWTs, it never signs them);
3. runs the migrations;
4. seeds **one** verified, accepting cardiologist in `Africa/Cairo` — a full Sun–Sat 09:00–17:00
   working week, two consultation types (`Initial consultation` 30 min / 45000, `Follow-up` 15 min /
   25000) — plus a patient profile (booking snapshots the patient timezone, so the profile must
   exist);
5. mints a patient JWT (`user_id: 2001`, `role: patient`, `status: active`);
6. boots the API on `:3311` with `BOOKING_AGENT_ENABLED=true`;
7. drives turn 1 → turn 2 → confirm, then dumps the audit trail.

**`IDENTITY_BASE_URL` points at `http://localhost:9/unused` on purpose** — Identity is unreachable
throughout, so the run doubles as a live check of the Case-2 **degrade** policy (see the finding
below).

**Auth is a COOKIE, not a bearer header** (`src/lib/auth/authenticate.ts`).

## The exact calls

```bash
# ── turn 1 — no sessionId: the server mints one
curl -s -X POST http://127.0.0.1:3311/api/ai/booking-agent/messages \
  -H 'Content-Type: application/json' \
  -H "Cookie: access_token=$PATIENT_JWT" \
  -d '{"message":"I need to see a cardiologist sometime next week, ideally in the morning."}'

# ── turn 2 — carrying the sessionId forward
curl -s -X POST http://127.0.0.1:3311/api/ai/booking-agent/messages \
  -H 'Content-Type: application/json' \
  -H "Cookie: access_token=$PATIENT_JWT" \
  -d '{"sessionId":"'"$SESSION"'","message":"The initial consultation works. Please take the earliest morning slot you found and make me an offer."}'

# ── confirm — strict idempotency: the Idempotency-Key is MANDATORY
curl -s -X POST http://127.0.0.1:3311/api/ai/booking-agent/bookings \
  -H 'Content-Type: application/json' \
  -H "Cookie: access_token=$PATIENT_JWT" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"sessionId":"'"$SESSION"'","proposalId":"'"$PROPOSAL"'"}'
```

## Result — the full flow worked end to end

| Step | Tools called | Tokens | Outcome |
|---|---|---|---|
| **Turn 1** — *"I need a cardiologist next week, mornings"* | `search_doctors`, `find_available_slots` | **4,701** | 200; `proposal: null`; the model searched and then read real availability in the same turn |
| **Turn 2** — *"take the earliest morning slot and make me an offer"* | `propose_booking` | **6,030** | 200; a server-authored `proposal` returned |
| **Confirm** — `POST /ai/booking-agent/bookings` | *(none — no LLM in this path)* | 0 | **201**; a real consultation row |

The created consultation:

| Field | Value |
|---|---|
| `id` | `129cc5aa-4f9a-430a-a163-78c5e29409c2` |
| `startsAt` | `2026-08-03T06:00:00.000Z` |
| `durationMinutes` | `30` |
| `price` / `currency` | `45000` **EGP** (minor units) |
| doctor timezone | `Africa/Cairo` (06:00Z = 09:00 local — the first slot of the working day) |

The audit trail, read straight out of `audit_logs`, contained **both** rows in order:

```
agent.booking_proposed   | entity_id = NULL                                   | proposalId = …
agent.booking_confirmed  | entity_id = 129cc5aa-4f9a-430a-a163-78c5e29409c2   | proposalId = …
```

`entity_id` is `NULL` on the proposal because **a proposal is not a row in any table** — exactly as
the spec says. Both rows carry scalars only.

## Confirmed behaviours worth calling out

- **The two-call shape of a turn is real.** Turn 1 spent 4,701 tokens across a `search_doctors` +
  `find_available_slots` round and then a second model call to narrate; turn 2 spent 6,030 because
  the conversation history and the slot list are re-sent on every call. **A turn is not one model
  call, and the worst-case-turn reservation (§7.3) is not theoretical.**
- **The model never touched the write path.** The confirmation request body contains only
  `sessionId` + `proposalId`; the booked terms came from the server's stored proposal.
- **Times round-tripped correctly through the tz layer.** The model was shown UTC instants, the offer
  carried `doctorTimezone: Africa/Cairo`, and the consultation start (`06:00Z`) is 09:00 Cairo — the
  first slot of the seeded working day.
- **`doctorName` came back as `"Unavailable"`.** This is **not a bug**: Identity was deliberately
  unreachable for the whole run, and this is Case-2 batch profile hydration **degrading exactly as
  designed** (CLAUDE.md §14 — degrade, never fail). Search still returned the doctor, the slots, the
  fee and the timezone; the proposal was still valid; the booking still committed. Only the display
  name fell back to the placeholder. This is the single most reassuring line in the run.

## Known gap in the demo script itself

The script prints a **"SPEND LOG (`ai_inferences`)"** section querying
`WHERE kind='booking_agent_turn'`. **That row never exists** — the per-turn `ai_inferences` write was
dropped in the late simplification ([tasks.md](./tasks.md) deviation 2/3), so the section printed
nothing. The step is a leftover from the pre-simplification design and is recorded here rather than
quietly deleted, because it is also the honest statement of the observability gap: **agent spend is
only in the log line and the Redis counters.**

## Not verified by hand

Everything below is covered by the automated suites, **not** by this run:

- **RBAC** — doctor/admin `403`, anonymous `401` on both endpoints (integration cases).
- **Session ownership** — another patient replaying a live `sessionId` gets `404`, not `403`;
  unknown `sessionId`/`proposalId` alike (integration cases).
- **Strict idempotency** — a missing `Idempotency-Key` is `400`; a repeated key replays the same
  `201`; a different key replaying a consumed proposal is `404` (integration cases).
- **Grounding rejections** — an ungrounded slot and a well-formed but never-retrieved `doctorId` are
  rejected server-side and the model recovers inside the same turn (integration cases).
- **Prompt injection** — a doctor-authored bio is defanged before it reaches the model (integration
  case). No adversarial bio was tried against the **real** model.
- **The kill switch** — `503 BookingAgentDisabled` with no provider call and no Redis session, and
  manual booking unaffected while the agent is off (integration cases).
- **Budget exhaustion, breaker-open, Redis-down** — unit tests only. No real provider outage was
  observed.
- **Loop exhaustion** — unit tests only; the real model never needed more than two rounds here.
- **Per-turn latency under load** — not measured. The two turns in this run were interactive-fast but
  were not timed, and the 90-second turn deadline added afterwards has never been hit in a real run.
- **A non-UTC doctor's slot across UTC midnight** — the tz bug the review found (spec §5.3) was fixed
  after this run; the demo's doctor is `Africa/Cairo` and its slots do not straddle UTC midnight, so
  the run neither triggered nor cleared it.
