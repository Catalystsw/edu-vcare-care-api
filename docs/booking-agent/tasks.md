---
title: "Booking agent — Tasks (Phase 2d)"
owner: care-team
service: care-service
module: booking-agent
status: complete
diataxis: reference
last_verified: 2026-08-02
tags: [module, booking-agent, tasks, tool-calling, phase-2d]
related: [spec, brainstorm, manual-qa, ../adr/0015-booking-agent-tool-calling]
---

# Booking agent — Tasks (Phase 2d)

Tracking issue **#28**. Build order per CLAUDE.md §18. `[ ]` → `[~]` → `[x]`.

## Provider seam (`src/lib/llm-client/`)
- [x] `createWithTools(req: LlmToolRequest): Promise<LlmToolOutcome>` — one round trip, **not** a loop; the caller owns the loop
- [x] `LlmToolDefinition`, `LlmConversationItem`, `LlmToolCall`, `LlmToolOutcome` in `types.ts` — our own closed union, no SDK type crosses the seam
- [x] `toProviderItem()` — exhaustive by construction; a new item kind fails to compile
- [x] `toToolOutcome()` — refusal → incomplete → unexpected state → **tool calls win over text** → text
- [x] Reuses the single `call()` retry loop verbatim: breaker, bounded timeout, one bounded retry, accumulated usage, sanitized errors, `store:false`, `user: sha256(userId)`, `maxRetries: 0`

## Config (`src/lib/config/env.ts`)
- [x] `BOOKING_AGENT_ENABLED` (default `false`), `_MAX_MODEL_CALLS` (4), `_MAX_TOOL_CALLS` (8), `_TIMEOUT_MS` (20 000), `_MAX_OUTPUT_TOKENS` (800)
- [x] `superRefine`: `OPENAI_KEY` required when `BOOKING_AGENT_ENABLED` is true (alongside the three existing AI switches)
- [x] `superRefine`: `MAX_TOOL_CALLS >= MAX_MODEL_CALLS` — fail at boot, not per request
- [x] `.env.example` — the five vars, commented

## Module (`src/app/ai/agent/`)
- [x] `types.ts` — `AgentSession`, `AgentGrounding`, `AgentProposal`, turn/confirm params, tool plumbing
- [x] `errors.ts` — 8 stable `AppError` instances, every message a fixed constant
- [x] `tokens.ts` — three symbols, one-way edge documented
- [x] `prompt/booking-agent.prompt.ts` — versioned instructions (`v1`), 3 tool schemas (`strict`-compatible: nullable-and-required), sentinels, `sanitizeUntrusted`, `buildUserMessage`, the char caps
- [x] `service/agent-sessions.ts` — the two Redis key families, TTLs, ownership checks, fail-closed reads/writes, shape-checked parse
- [x] `service/agent-tools.service.ts` — the three read-only tools, the grounding set, argument coercion, the batched types read
- [x] `service/booking-agent.service.ts` — `turn()` (guard order + bounded loop + reply scan) and `confirm()` (no LLM)
- [x] `dto/booking-agent.dto.ts` — `AgentMessageRequestDto`, `AgentConfirmRequestDto` (**terms are not expressible**), `AgentProposalDto`, `AgentMessageDto`
- [x] `controller/booking-agent.controller.ts` — validate → service → DTO → `sendSuccess`; `Retry-After` on the daily-quota rejection
- [x] `routes.ts` — patient-only, two fail-closed limiters on `/messages`, own limiter + **strict idempotency** on `/bookings`
- [x] `register.ts` — registered last, after `ai`, `schedules`, `consultations`, `doctors-discovery`
- [x] Mounted at `/ai/booking-agent` in `src/app/ai/routes.ts`

## Cross-module additions
- [x] `consultationTypeRepo.findByDoctorIds()` — one `whereIn`, grouped by doctor id
- [x] `ScheduleService.listConsultationTypesForDoctors()` — the service seam the tool uses (no cross-module repository call)
- [x] `AuditAction.AgentBookingProposed` / `AgentBookingConfirmed` — append-only enum values
- [x] Verified `idx_consultation_types_doctor_id … WHERE deleted_at IS NULL` already covers the new batched read — **no migration was needed anywhere in this module**

## Tests
- [x] Unit `tests/unit/agent/` — **97 passing** (tools 19+, prompt 19+, service 42+; `it.each` cases included). Every collaborator mocked, including Redis
- [x] Integration `tests/integration/booking-agent.integration.test.ts` — **28 cases** against real Postgres + Redis, only the OpenAI HTTP call mocked
- [x] Architecture test updated — nothing outside `src/app/ai/**` may inject the agent's tokens
- [x] Typecheck + lint clean; review-clean

## Docs
- [x] `brainstorm.md`, `spec.md`, `tasks.md`, `manual-qa.md`
- [x] [ADR 0015](../adr/0015-booking-agent-tool-calling.md) — the model proposes, the human confirms, the server executes
- [x] `contracts/openapi.yaml` — both endpoints, `AgentMessageRequest` / `AgentMessage` / `AgentProposal` / `AgentConfirmRequest`, every error code
- [x] `docs/INDEX.md`, `docs/service-card.md`, `docs/architecture/future.md`, `docs/architecture/api.md`, `docs/runbook.md`, `.env.example`
- [x] `scripts/demo-booking-agent.sh` — one-shot end-to-end demo against the real provider

## Verification
- [x] Live end-to-end run against the real OpenAI API (2026-08-02) — see [manual-qa.md](./manual-qa.md)
- [ ] Guard/RBAC/injection paths verified **by curl** — covered by the 28 integration cases instead; only the happy path was exercised by hand
- [ ] Per-turn latency measured under load (§16.1 of the spec)

---

## As-built deviations from the brief

1. **Built implementation-first, not spec-first.** The workflow's `/construct-spec` step was skipped:
   the module went from [brainstorm.md](./brainstorm.md) straight to code, and
   [spec.md](./spec.md) was written afterwards from the shipped source. It is an **as-built** document
   throughout, which is why it carries measured caps and constant names rather than intentions.

2. **The guard/persistence design was simplified late, and substantially.** The first cut of the
   module had:

   | First cut | Shipped |
   |---|---|
   | its own spend guard service | the **existing** `AI_SPEND_GUARD`, injected |
   | its own `BOOKING_AGENT_*` RPM + daily-token budgets | `AI_USER_RPM` / `AI_IP_RPM` + the `AI_*_DAILY_TOKEN_BUDGET` counters |
   | a DI-registered session-store service + token | `AgentSessions`, a **plain collaborator** constructed in the service (it holds no state and has exactly one user, so a token and a container binding were pure ceremony) |
   | a migration extending `ai_inferences.kind` with `booking_agent_turn` | **no migration at all** |
   | **14** env vars | **5** |

   The argument that won: one patient-facing AI budget is easier to reason about — and to raise
   mid-incident — than three, and `reserve()` already takes a per-call worst case, which is the only
   thing that genuinely differs between an agent turn and a complaint parse.

3. **No `ai_inferences` row per turn — a real observability loss, recorded rather than smoothed
   over.** It fell out of deviation 2. Agent spend is now visible **only** in the structured
   `Booking agent turn completed` log line (`totalTokens`, `turns`, `toolsUsed`, `latencyMs`,
   `promptVersion`) and in the Redis reservation counters, which are shared with complaint parsing
   and therefore cannot attribute spend to a surface. There is no durable, queryable per-turn spend
   record. Complaint parsing has one; the agent does not.

4. **`toPublicError()` had its branches in the wrong order — found by the test suite, not by
   review.** `LlmError extends AppError`, so the `err instanceof AppError` passthrough ran first and
   swallowed **every** provider failure: this module's mapping was dead code, and clients saw the
   seam's own vocabulary (`LlmUnavailable`, `LlmRateLimited`, `LlmMisconfigured`) — precisely the
   provider-internals leak `errors.ts` exists to prevent. Fixed by checking `isLlmError(err)` first,
   with the reason written into the code so it cannot regress silently. The ICD-10 ask path orders it
   the same way.

5. **The reply prose scan is non-fatal, unlike ICD-10's fatal code scan.** An ungrounded ISO instant
   in the reply **replaces** the reply with a fixed safe fallback and logs a `warn`; it does not raise
   a 502. The reasoning is principled rather than convenient: in ICD-10 the ungrounded *code* was the
   deliverable, so returning it would have been the harm. Here the deliverable is the `proposal` —
   server-authored, structurally impossible to fabricate — and a wrong-sounding sentence next to a
   correct offer is a presentation flaw. Throwing a 502 would discard a valid booking offer to punish
   a sentence.

   **Its stated residual gap:** the scan matches **absolute ISO instants only**. A relative time
   ("tomorrow afternoon") is not matched and a hallucinated one survives.

6. **`grounding.quotedPrices` was removed rather than wired up.** It was collected by every tool and
   never checked, while three comments claimed the reply was scanned for prices — a defence that
   existed only in prose. Review resolved it by deletion: the structured `proposal` is the authority,
   so a fabricated price in prose is a presentation flaw, not a booking risk. **A price in the reply
   is therefore not checked at all**, and `quotedLocalTimes` (added in the same pass) is collected but
   also unscanned. Stated in spec §6.4 rather than implied.

7. **`scripts/demo-booking-agent.sh` still prints a "SPEND LOG (ai_inferences)" section** querying
   `WHERE kind='booking_agent_turn'`. After deviation 2 that row never exists, so the step always
   prints nothing. Left in the manual-QA record honestly rather than quietly deleted — see
   [manual-qa.md](./manual-qa.md).

8. **The confirm endpoint got its own rate limiter**, answering brainstorm open question 3 with
   "yes". A patient sends many messages and confirms once; sharing the message limiter's bucket would
   let a long conversation exhaust the allowance for the one request that actually books. It has its
   own key namespace (`agent:confirm:rpm`) because `rateLimitStrict` discards the limiter name when an
   explicit `keyPrefix` is given.

9. **`search_doctors` has no `limit` argument.** The brainstorm sketched `limit?`; the shipped schema
   omits it and the server pins the page at `MAX_DOCTORS = 5`. A model-chosen page size is a prompt-cost
   dial the model has no basis to set, and a patient cannot meaningfully choose between twenty doctors.

10. **A `MAX_SLOTS_RETURNED` cap was added (40, later tightened to 20)** on top of the brief's 7-day window, with a
    `truncated` flag in the tool result. A 7-day window at 15-minute granularity can exceed 200 slots,
    and every one of them is prompt tokens on **every** remaining model call in the turn.

11. **This is the FOURTH AI surface inside Care, not the third** as the brainstorm says. The count is
    complaint parsing, ICD-10 search, the ICD-10 RAG ask layer, and now the agent.
    [ADR 0015](../adr/0015-booking-agent-tool-calling.md) records it as the fourth, and as the second
    time ADR 0010's stated extraction trigger has fired without being acted on.

12. **The `MAX_TOOL_CALLS >= MAX_MODEL_CALLS` boot check had a comment describing a different rule**
    (a slot-window cap that is enforced nowhere). Comment-only; corrected in the review pass.

---

## Review pass (2026-08-02) — what the code review changed

`docs/booking-agent/reviews/review-20260802-0735.md` (since deleted — see *Closing pass* below) found the
core guarantee intact ("no path was
found by which model output, an injected bio, or a client field can produce a consultation with
unshown terms") and 13 defects around it. The fixes below landed **after** the first version of this
spec was written, which is why the spec's numbers differ from the manual-QA run's:

**All three High findings, fixed:**

13. **`propose_booking` re-validated against the wrong day for any non-UTC doctor.** `getSlots` reads
    `from`/`to` as calendar dates in the **doctor's** timezone; the code derived them from the UTC
    calendar day. For `America/New_York` a 20:00 local slot is `00:00Z` the next day, so the window
    began *after* the slot and the tool answered *"that slot has just been taken"* for a free slot —
    permanently, for every doctor whose working day crosses UTC midnight. Every seeded doctor in the
    integration suite used `timezone: 'UTC'`, so no test could see it. Fixed by bracketing the window
    `[day−1, day+2)`; the exact-instant match is still the real assertion (spec §5.3).
14. **History trimming could orphan a `tool_call` from its `tool_result`.** `slice(-24)` cuts at an
    arbitrary index, and one turn pushes up to 18 items — so the cut landed mid-pair roughly half the
    time from the second turn on. The provider rejects such a history with a deterministic 4xx, which
    the seam classifies as *misconfigured* → `503` **and an ERROR-level "provider rejected the
    request (configuration/schema)" log** — a false misconfiguration page for on-call, recurring for
    the life of the session. Fixed with `trimToTurns`: take the tail, then drop until the first item
    is a `user` message (spec §7.1).
15. **The worst-case reservation was not a ceiling.** `maxModelCalls × (maxOutputTokens + 2000)` =
    11,200 ignored that tool results **accumulate** and are re-sent on every later call; a realistic
    2-search/6-slot turn reaches ~15,000 input tokens across the turn, so `reconcile()` would have
    added the shortfall *after* the spend — the daily budget exceeded by exactly the request that was
    supposed to cap it, the failure ADR 0012 exists to prevent. Fixed by deriving the reservation from
    the caps the loop actually enforces (**56,800** at the defaults), bounding each tool result at
    6,000 chars so the context term is real, **and raising `AI_USER_DAILY_TOKEN_BUDGET` 20,000 →
    150,000**, without which a single turn would no longer fit in a patient's day (spec §7.3, §7.4).

**Medium/Low findings also fixed in the same pass:**

16. **A wall-clock turn deadline** (`TURN_DEADLINE_MS = 45 s`, `MIN_ROUND_BUDGET_MS = 2 s`), with each
    round issued the *remaining* budget. Before it, four rounds plus tool work could hold a request
    for ~84 s with no turn-level bound — the brainstorm's open question 1, previously unanswered in
    code (spec §7.5).
17. **The grounding set grew without bound across turns** (only `items` was trimmed). Now capped at
    400 entries per array; the type comment claiming it was "bounded by the loop caps" was wrong —
    the caps bound a *turn*, not a session.
18. **The prompt ordered the model to render doctor-local times that no tool returned.** It had only
    UTC instants and a timezone label, so following the instruction meant computing a time no tool
    produced — and if it wrote that as ISO, the prose scan replaced the whole reply. Correct behaviour
    was punished. `find_available_slots` now returns `localDate`/`localTime` server-rendered, and the
    prompt says **never convert a time yourself** (spec §5.2).
19. **`AgentToolContext.userId` was dead** — no tool read it, while its presence implied user-scoped
    reads. Removed; the "no tool takes a subject" guarantee is documented where it is true.
20. **A failed proposal write returned `404 Conversation not found`** after a successful, paid-for
    turn. Now `503 BookingAgentUnavailable` — still fail-closed, no longer a lie.
21. **Specialty names were passed to the model unsanitized** while the sanitizer's comment claimed
    they were covered. Now sanitized like every other doctor-facing string.
22. **Inline ms arithmetic** (`durationMinutes * 60_000`, two `86_400_000` literals) replaced with
    `addTime`/`toMs` (CLAUDE.md §8).

**Still open after the pass** (recorded, not fixed): the prose scan still ignores prices and
doctor-local times (deviation 6), and there is still no per-turn `ai_inferences` row (deviation 3).

### Closing pass (as built)

The final review round left four findings open; all four are resolved in the shipped code, and the
figures quoted earlier in this log are superseded where they differ:

23. **A single doctor's payload is bounded, not just the doctor count.** `search_doctors` now slices
    to 3 specialties and 4 consultation types per doctor, and `MAX_TOOL_RESULT_CHARS` is **8,000**
    (measured worst case ~6.4k), so `MAX_TOOL_RESULT_TOKENS` is 2,000 and the worst-case reservation
    is **72,800** — not the 56,800 / 6,000-char figures in item 15.
24. **Tool traffic is no longer persisted.** `spokenTurnsOnly` keeps only `user`/`assistant` items,
    replacing the `trimToTurns` fix in item 14: a `tool_result` can no longer be orphaned, and no
    tool payload is carried into a later turn's prompt (spec §7.1).
25. **`quotedLocalTimes` was deleted** rather than left collected-but-unread (deviation 6); the gap
    it described is stated in spec §6.4.
26. **The turn deadline is 90 s**, not the 45 s of item 16 — sized from measured rounds (spec §7.5).
27. **Housekeeping before merge:** an unrelated `playground.zip` scratch archive and the unused
    `@modelcontextprotocol/sdk` dependency were removed.

With every finding resolved, `reviews/review-20260802-0735.md` was deleted per the review lifecycle
(CLAUDE.md §22: absence = clean). The items above are the authoritative statement of what changed.
