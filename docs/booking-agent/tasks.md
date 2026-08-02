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

6. **`grounding.quotedPrices` is collected but never checked.** Every tool pushes fees and prices into
   it, and the reply scan currently reads only `quotedInstants`. It is a half-built defence: harmless,
   but it should either be used or removed. Tracked as spec §16.3.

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

10. **A `MAX_SLOTS_RETURNED = 40` cap was added** on top of the brief's 7-day window, with a
    `truncated` flag in the tool result. A 7-day window at 15-minute granularity can exceed 200 slots,
    and every one of them is prompt tokens on **every** remaining model call in the turn.

11. **This is the FOURTH AI surface inside Care, not the third** as the brainstorm says. The count is
    complaint parsing, ICD-10 search, the ICD-10 RAG ask layer, and now the agent.
    [ADR 0015](../adr/0015-booking-agent-tool-calling.md) records it as the fourth, and as the second
    time ADR 0010's stated extraction trigger has fired without being acted on.

12. **The `MAX_TOOL_CALLS >= MAX_MODEL_CALLS` boot check is correct; its in-code comment is not.**
    The comment in `env.ts` explains the rule in terms of the slot-window cap ("a slot window wider
    than the model is allowed to request…"), which is a different concern entirely — the check
    compares the two loop caps. The *message* the user sees is right ("each model call may request a
    tool"). A comment-only fix, noted here so it is not mistaken for a behavioural bug.
