---
title: "AI module — Brainstorm (Phase 2a: LLM complaint parsing)"
owner: care-team
service: care-service
module: ai
status: approved
diataxis: explanation
last_verified: 2026-07-30
tags: [module, ai, llm, openai, phase-2a, complaint-parsing, security, prompt-injection, spend-guard, brainstorm]
related:
  - spec
  - ../prd/phase-1
  - ../architecture/future
  - ../architecture/security-and-privacy
  - ../adr/0010-llm-integration-inside-care
  - ../adr/0011-no-raw-complaint-text-at-rest
  - ../adr/0012-token-budget-reserve-reconcile
  - ../audit/spec
  - ../specialties/spec
---

# AI — Brainstorm (Phase 2a: LLM complaint parsing)

_Date: 2026-07-30 • Status: brief_

## Problem & purpose

Patients describe symptoms in prose, not dropdowns. The hub PRD §12 identifies **complaint parsing**
as the first Phase-2 AI capability: free-text symptoms → structured symptoms, duration, urgency, and a
**suggested specialty**. With thousands of doctors, correct routing *is* the product.

This iteration builds **only the LLM integration** — a single generative call with structured output.
It is the foundation the other four PRD capabilities extend, and it is deliberately built without
them so the LLM seam itself is understood end-to-end first.

**Advisory, never clinical.** The output is a routing hint for discovery. It never reaches a
`medical_records` clinical field, never becomes a diagnosis, and is never a booking dependency.

## In scope (this iteration)

- `src/lib/llm-client/` — the single seam that knows OpenAI exists (`openai` v7, **Responses API**)
- `src/app/ai/` — a standard Care module (CLAUDE.md §5 skeleton)
- `POST /api/ai/complaints:parse` — parse a free-text complaint into validated structured output
- `GET /api/ai/inferences` — the caller's own inference history, cursor-paginated
- One migration: `ai_inferences` (spend + audit record; **no raw complaint text**)
- Production hardening: prompt-injection defense in depth, fail-closed **token-budget** spend guard,
  audit entries, PII-free logging, kill switch, circuit breaker
- Retention: `npm run purge:ai` (30 days), cron/scheduled-task driven, documented in the runbook

## Out of scope

Deferred deliberately, recorded so the boundary stays intentional:

| Deferred | Belongs to |
|---|---|
| RAG / help assistant over `help_articles` | PRD §12, needs a retrieval layer |
| Embeddings / ICD-10 diagnosis coding | PRD §12, needs a vector store |
| Tool calling / booking agent | PRD §12, needs tool definitions + guard review |
| Pre-consultation summary | PRD §12 (pure LLM, but a second surface — next iteration) |
| Streaming responses | no client need yet |
| Moderation pre-check (`omni-moderation-latest`) | see Constraints; extra latency + spend, clinical false-positive risk |
| Real escalation delivery (page/notify a human) | no notification service exists yet — escalation is flag + audit |
| Multi-provider abstraction | one provider; premature abstraction |

## Key entities & relationships

**`ai_inferences`** — the only new table. A spend-and-outcome record, not a clinical record.

| Column | Notes |
|---|---|
| `id BIGSERIAL` PK, `public_id UUID` | CLAUDE.md §4 |
| `kind VARCHAR(40) CHECK ('complaint_parse')` | extensible for later capabilities |
| `requested_by_user_id BIGINT NOT NULL` | Identity **reference**, never an FK |
| `input_sha256 CHAR(64)`, `input_chars INT` | **raw complaint text is never stored** (ADR 0011) |
| `output JSONB`, `status CHECK ('succeeded','failed','refused')` | failures persisted too — a spend log of successes only hides real cost |
| `error_code VARCHAR(60)`, `red_flag BOOLEAN` | |
| `model VARCHAR(60)`, `prompt_version VARCHAR(20)` | a prompt change is attributable |
| `input_tokens INT`, `output_tokens INT`, `latency_ms INT` | durable actual spend |
| `created_at TIMESTAMPTZ` | retention scan key |

Indexes: `(requested_by_user_id, created_at DESC)` history · `(created_at)` purge scan ·
`(input_sha256)` dedup. Relationship to existing tables: `suggestedSpecialty` is resolved against
`specialties.slug` via the specialties **service** (never its repository — CLAUDE.md §3); audit
entries go to the existing `audit_logs` through `AuditService`.

## Primary flows / endpoints

### `POST /api/ai/complaints:parse`
`authenticate` → `rateLimitStrict` (user + IP) → `spendGuard.reserve` → `idempotency` → service

1. Normalize input (NFKC; strip zero-width + bidi-override characters), then validate
   (`@MinLength(10) @MaxLength(2000)`)
2. Content-hash cache hit (`ai:hash:<sha256>`) → return cached, zero spend
3. Reserve worst-case tokens; over budget → `429`/`503` **before** any provider call
4. `responses.create`: system prompt in `instructions`, untrusted user text delimited in `input`,
   `text.format = {type:'json_schema', strict:true}`, `max_output_tokens`, `store: false`,
   `user: sha256(userId)`
5. Reconcile the reservation against `usage`; persist `ai_inferences`; audit
6. Validate the model's JSON: hardened parse → `class-validator` DTO → `urgency` enum →
   `suggestedSpecialtySlug` **allow-listed against the catalog** (unknown ⇒ `null`, never invented)
7. Red flag ⇒ `redFlag: true`, `urgency: 'emergency'`, human-facing advisory, audit entry

Response: `{ id, symptoms[], durationDays, urgency, suggestedSpecialty|null, redFlag, advisory,
model, promptVersion }`

### `GET /api/ai/inferences`
Own history only, cursor-paginated. Deny-by-default; cross-owner access returns **404 not 403**
(§15). Admins excluded — health-adjacent data.

## Constraints & guideline notes

**Conflicts surfaced and resolved with the user:**

1. **Placement.** The hub PRD §12 and this repo's `docs/architecture/future.md` both state AI is
   *not* a module inside Care but a separate third service. The user chose to build it **here** for
   this learning phase. Recorded as **ADR 0010**; `future.md` and the hub PRD must be amended, since
   they currently assert the opposite. **Not** a silent deviation.
2. **`zod` is env-only** (CLAUDE.md §2), so `responses.parse` + `zodTextFormat` are not used. The
   output schema is a hand-written JSON Schema constant; the parsed object is validated through a
   `class-validator` DTO like every other request/response in the service.
3. **Existing `rateLimit` fails open** (correct for public search: availability over enforcement).
   That posture is wrong for an endpoint that spends money, so a **fail-closed** `rateLimitStrict`
   is added beside it. The existing limiter is unchanged.
4. **Moderation pre-check skipped** — structured outputs, the length cap, and output allow-listing
   contain the realistic risk; a second call doubles latency and spend, and clinical language is a
   false-positive source. Deliberate deferral, not an oversight.
5. **Never log clinical data or PII** (CLAUDE.md §8). Logs carry `input_sha256`, token counts,
   latency, status, model — never the complaint text or raw model output. OpenAI SDK errors can
   embed the request body, so errors pass a sanitizer before reaching the logger.

**Prompt-injection defense in depth** (threat here is *output* manipulation — no tools to hijack, no
retrieved documents yet):

| Layer | Effect |
|---|---|
| system prompt in `instructions`; user text only in `input` | user text cannot occupy the instruction channel |
| user text delimited and labelled untrusted data | "ignore previous instructions" holds no privileged position |
| `strict: true` JSON Schema | the model **cannot** emit prose — the classic payload has no output channel |
| NFKC + zero-width/bidi stripping | invisible-character injection cannot hide in the input |
| hardened JSON parse (`__proto__`/`constructor`/`prototype` rejected), body-size cap | model-authored JSON treated as untrusted input |
| schema output bounds (≤10 symptoms, ≤80 chars, `durationDays` 0–3650) | a schema-valid but abusive output cannot bloat storage or response |
| slug allow-listed against `specialties`; `urgency` against an enum | fabricated/injected values dropped, not returned |
| model output never re-fed as a prompt, never rendered as instructions | no second-order injection |
| no `previous_response_id`, no conversation state | no cross-user context bleed by construction |

**Spend guard — fail-closed, measured in tokens** (ADR 0012). A request-count quota is a poor spend
proxy, and a post-hoc token counter lets the boundary request overshoot. Two-phase instead:

```
PRE   worst_case = ceil(input_chars / 4) + OPENAI_MAX_OUTPUT_TOKENS
      INCRBY user + global daily counters by worst_case      (reserve)
      over budget -> release, reject, NO provider call
POST  actual = usage.input_tokens + usage.output_tokens
      DECRBY (worst_case - actual)                           (refund overshoot)
      on provider error: refund all except tokens `usage` reports consumed
```

| Layer | Key | Unit |
|---|---|---|
| admission control | `ai:rpm:user:<id>` / `ai:rpm:ip:<ip>` | requests/min, fail-**closed** |
| per-user budget | `ai:tok:user:<id>:<date>` | tokens/day |
| global breaker | `ai:tok:global:<date>` | tokens/day |

**Failure policy — degrade visibly, never corrupt.** Provider down, breaker open, Redis down, or
`AI_ENABLED=false` ⇒ a clean `503` in the shared envelope (§16) with `correlationId`. No Care core
path (search, booking, records) gains a dependency on this module, so an OpenAI outage cannot touch
the marketplace. 10s timeout, one bounded retry with jitter, `retry-after` honored on 429, circuit
breaker after N consecutive provider failures.

**Env additions** (`lib/config/env.ts`, zod, secrets with no defaults — §8): `OPENAI_KEY` (name
matches the existing `.env`), `OPENAI_BASE_URL`, `OPENAI_MODEL`, `OPENAI_MAX_OUTPUT_TOKENS`,
`OPENAI_TIMEOUT_MS`, `OPENAI_PRICE_PER_1M_INPUT`, `OPENAI_PRICE_PER_1M_OUTPUT`, `AI_ENABLED`,
`AI_USER_RPM`, `AI_IP_RPM`, `AI_USER_DAILY_TOKEN_BUDGET`, `AI_GLOBAL_DAILY_TOKEN_BUDGET`,
`AI_RETENTION_DAYS`.

**Contract change needed:** two new operations plus a new `ai` tag in `contracts/openapi.yaml`
(source of truth — §22 rule 2), and a `docs/service-card.md` dependency entry for OpenAI as a new
external dependency.

## Open questions

1. **Model name** — `OPENAI_MODEL` is env-driven; the default will be chosen by listing the models
   actually available to the configured key (`client.models.list()`) rather than hardcoding a guess.
2. **Budget defaults** — starting values for `AI_USER_DAILY_TOKEN_BUDGET` /
   `AI_GLOBAL_DAILY_TOKEN_BUDGET` are an operational judgement; seeded conservatively and recorded in
   the runbook for tuning once real usage exists.
3. **Idempotency strictness** — planned non-strict (`Idempotency-Key` honored when supplied) since
   parsing is advisory and not state-changing in the booking sense; the content-hash cache already
   prevents duplicate spend. To confirm during spec review.
4. **Red-flag taxonomy** — v1 lets the model set `redFlag` under prompt guidance. A deterministic
   server-side keyword backstop (so a missed flag is not solely the model's judgement) is worth
   considering; flagged for the spec.

## Success criteria

- A free-text complaint returns validated structured output; an unknown specialty yields `null`
  rather than an invented slug
- A prompt-injection payload cannot change the output shape, escape the JSON schema, or produce a
  specialty outside the catalog
- The complaint text appears in **no** log line and in **no** database column
- The token budget is never exceeded, including by the boundary request; Redis down ⇒ `503`, never
  unbounded spend
- Every call — success, failure, refusal — leaves an `ai_inferences` row with real token counts
- An OpenAI outage leaves search, booking, and records completely unaffected
- `npm run purge:ai` removes rows past the retention window, is safe to re-run, and reports counts
- No test ever spends a real token
- `npm run typecheck` and the full suite green; every §13 rule this module touches unit-tested

## Next step

`/construct-spec ai` → `docs/ai/spec.md`.
