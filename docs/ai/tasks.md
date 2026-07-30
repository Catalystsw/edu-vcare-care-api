---
title: "AI module — Tasks (Phase 2a: LLM complaint parsing)"
owner: care-team
service: care-service
module: ai
status: in-progress
last_verified: 2026-07-30
tags: [module, ai, llm, openai, phase-2a, tasks]
related:
  - spec
  - brainstorm
  - ../../contracts/openapi.yaml
---

# ai — Tasks

_Source: docs/ai/spec.md (v1.1, approved) • Contract: contracts/openapi.yaml • Updated: 2026-07-30_
_Branch: `feat/ai-llm-complaint-parsing` • Tracking issue: **#21**_

## Legend
- [ ] todo  ·  [~] in-progress  ·  [x] done

## Prerequisites (spec §18, steps 0.x)
- [x] (dep) `openai@^7` present in `package.json` (ADR 0010 — the only new runtime dep)
- [x] (env) `src/lib/config/env.ts` — 13 new keys + `superRefine` (OPENAI_KEY required when AI_ENABLED) + `openai`/`ai` groups (§14)
- [x] (env) `.env.example` + `.env.test.example` gain the 13 keys; `tests/setup.ts` defaults gain a fake `OPENAI_KEY`
- [x] (lib) `src/lib/http/rate-limit-strict.ts` — fail-CLOSED sibling, `keyPrefix`, `Retry-After` (§7.1); existing fail-open `rateLimit` untouched
- [x] (lib) `src/lib/llm-client/**` — `llm-client.ts`, `breaker.ts`, `sanitize.ts`, `errors.ts`, `types.ts` (§4)
- [x] (lib) `TOKENS.LlmClient` + `container.ts` registration (§4)
- [x] (pkg) `src/pkg/utils/string.ts` — `normalizeComplaintText` (§6.1); `utcDateKey` added to `src/pkg/utils/time.ts` (§7.2)
- [x] (audit) append `AiComplaintParse`, `AiRedFlagEscalated`, `AiInference` to `src/app/audit/enums.ts` — append-only (§11)
- [x] (step 0.7) `app.set('trust proxy', 1)` in `src/app.ts` (§7.1.1) + re-check the existing `rateLimit` tests
- [x] (step 0.8) `src/app/ai/red-flag-terms.ts` + `red-flag-backstop.ts` — English-only, `AWAITING CLINICAL REVIEW` (§12.3)

## The module (CLAUDE.md §18 build order)
- [x] (migration) `20260730000000_create_ai_inferences.ts` — table + 4 CHECKs + 4 indexes, each commenting its query path (§2)
- [x] (entity) `AiInference` — plain class, `Partial` ctor, no decorators (§21)
- [x] (request-dto) `ComplaintParseRequestDto` (`@Transform(normalize)` → bounds), `AiInferenceQueryDto` (§3.2)
- [x] (response-dto) `ComplaintParseDto.from(inference, specialty|null)`, `AiInferenceDto.from(entity)` (§3.3)
- [x] (output-dto) `ComplaintParseOutputDto` — the MODEL-output DTO, stricter than `validateBody` (§6.2)
- [x] (prompt) `prompt/complaint-parse.prompt.ts` (version `cp-1`, instructions, `buildInput`) + `prompt/complaint-parse.schema.ts` (`strict:true`) (§5)
- [x] (parse) `parse/parse-output.ts` — size cap → hardened `JSON.parse` → object gate → DTO (§6.2)
- [x] (advisory) `advisory.ts` — the four server-authored constants (§12.2)
- [x] (repository) `AI_INFERENCE_COLUMNS` + `toEntity`; `insertAiInference`, `listAiInferencesByUser` (keyset), `deleteAiInferencesOlderThan`; no `SELECT *` (§21)
- [x] (service) `service/ai-spend-guard.service.ts` — reserve / release / reconcile / content-hash cache / catalog cache, fail-CLOSED (§7)
- [x] (service) `service/ai.service.ts` — kill switch → breaker → cache → reserve → provider → validate → coherence+backstop → transaction (row + audit) → DTO view (§8)
- [x] (controller) `controller/ai.controller.ts` — arrow methods, validate → service → DTO → `sendSuccess`/`sendPaginated` (§21)
- [x] (routes) `routes.ts` — `authenticate` → `restrictTo('patient')` → 2× `rateLimitStrict` → `idempotency()`; plain literal `'/complaint-parses'` + `'/inferences'` (§3.1)
- [x] (wiring) `tokens.ts` + `register.ts`; `registerAi(container)` in `lib/di/container.ts` after specialties + AuditService (§18 step 9)
- [x] (mount) `routes.use('/ai', aiRoutes)` in `src/routes.ts`
- [x] (retention) `scripts/purge-ai-inferences.ts` + `"purge:ai"` npm script (§15)
- [x] (typecheck) `npm run typecheck` green
- [ ] (tests) unit §16.1 cases 1–31 + integration §16.2  ← handed to /write-tests
- [ ] (manual-qa) CURL smoke (§18 step 11, sub-cases a–h)  ← handed to /manual-qa
- [ ] (docs) contract additions (§17.1), ADRs 0010–0012, service-card, INDEX, runbook, future.md  ← handed to /update-docs

## As-built deviations from the spec

1. **Reconcile arithmetic uses `usage.total_tokens`, not `input_tokens + output_tokens`** (spec §7.4).
   All three fields exist on `ResponseUsage` in the installed `openai@7.1.0`, but with prompt caching
   the sum of the two diverges from the total, and `total_tokens` is the figure actually charged. The
   spend guard therefore reconciles on `totalTokens`; `LlmUsage` carries `{inputTokens, outputTokens,
   totalTokens}` and the row still persists the provider's `input_tokens`/`output_tokens` verbatim
   (§2.1 unchanged). `totalTokens` falls back to `inputTokens + outputTokens` when the provider omits it.
2. **`APIError.requestID`, not `err.request_id`** (spec §4.5 item 3). The installed SDK exposes the
   request id as `requestID` (camelCase) plus top-level `code`/`type`; `sanitize.ts` reads `requestID`
   **and** `request_id`, and both `err.code`/`err.error.code`, so the allow-list is populated whichever
   shape arrives. The allow-list itself is exactly as specified — nothing else is ever logged.
3. **`AiInferenceQueryDto.limit` is clamped, not only validated.** Spec §3.2 gives default 20 / max 100
   at the DTO; the service clamps again before the repository read so a non-HTTP caller cannot widen it.
4. **Catalog slug list for the prompt is read via `SpecialtiesService.list`** in pages until
   `MAX_CATALOG_SLUGS` (200) is reached (§5.3). `list` is cursor-paginated with a max of 100 per page,
   so the cap needs at most two calls; a failure at any point degrades to the empty catalog section.
5. **Step 0.7 (`trust proxy`) required no test edits.** `tests/unit/lib/rate-limit.test.ts` builds its
   `Request` object literally (`{ip: '203.0.113.7', …}`), so Express's `trust proxy` resolution is not
   exercised by it; no integration test asserts limiter behaviour or a synthetic `X-Forwarded-For`.
   Verified by re-running the whole suite after the change — 437/437 green, unmodified. The existing
   fail-open `src/lib/http/rate-limit.ts` was **not touched**.
6. **NEW `src/pkg/utils/promise.ts` (`withTimeout`) — bounds every Redis call in this module.** Not in
   the spec's file list; added because smoke-testing exposed a real defect. `ioredis` *queues* commands
   and retries the CONNECTION when Redis is unreachable, so an unbounded `await redis.…` does **not**
   fail fast: a reserve took **>40 s** to surface its error instead of failing closed, and the breaker's
   mirror read hung the request for the same. "Fail closed" that hangs for 40 s is not fail-closed. Every
   Redis operation in `ai-spend-guard.service.ts` and `llm-client/breaker.ts` now has a 1 s ceiling
   (a healthy Redis answers in ~1 ms). Measured after the fix: reserve fails closed in ~313 ms, a cache
   read misses in ~1 s, `isBreakerOpen` returns in ~103 ms. `src/lib/http/rate-limit.ts` has the same
   latent characteristic but is deliberately **left alone** (out of scope, and it fails open).
7. **NEW `src/app/ai/cost.ts` (`estimateCostUsd`).** Not in the spec's file list; the spec asks for an
   estimated-cost log field in **two** places (§7.4 the per-request log, §15.2 the purge summary) and the
   purge script deliberately does not boot DI, so the helper is a tiny shared pure module. Returns
   `undefined` when both price envs are `0`, so a log line omits the field rather than asserting `$0.00`.
8. **Breaker: `isOpen()` + `onNeutral()` added to the LlmClient surface.** §7.3 requires the service to
   check the breaker *before* reserving, but §4.1 only exposes `breakerState()` (in-process, sync).
   `isBreakerOpen()` consults the Redis mirror **without** consuming the half-open probe slot, so a
   cross-instance open breaker also avoids touching the budget. `onNeutral()` releases the probe slot
   after a deterministic 4xx, which per §4.4 must not count as an availability failure — without it the
   breaker could wedge half-open waiting for a probe that had already returned.
9. **`retry-after` waits extend the total call budget; a full timeout is never retried.** §4.4 states
   both "total budget = `OPENAI_TIMEOUT_MS + 1000 ms`" and "honor `retry-after` once if ≤ 2,000 ms",
   which cannot both hold literally (a 2 s wait does not fit in 1 s of slack). Resolution: our own
   jittered backoff consumes the slack, while a **provider-instructed** `retry-after` wait extends the
   deadline by exactly the amount waited; and a timeout failure is classified non-retryable outright
   (it spent the per-attempt deadline by definition). Verified: a full timeout makes exactly **1**
   provider call; a `5xx` makes exactly **2**; a deterministic `401` makes **1**.
10. **Red-flag matcher removes apostrophes rather than normalizing them.** Folding U+2019 → `'` alone
    still missed `can’t breathe` against a list entry of `cant breathe`. The matcher now strips ASCII
    and typographic apostrophes from *both* sides, so one apostrophe-free spelling per contraction
    covers `cant` / `can't` / `can’t`. Caught by smoke-testing (the phrase silently did **not** match
    before the fix) — a miss on the safety path, so worth calling out.
11. **`response.status` missing ⇒ treated as unavailable, not as completed.** The SDK types `status` as
    optional. Guessing "completed" would let a truncated body be parsed, which §4.3 forbids absolutely,
    so an absent status is a clean `503` instead.

## Verified by hand (no real OpenAI call was ever made)
Against a loopback stub provider and a local Redis, before hand-off to /write-tests:
- request contract: `store:false`, `user === sha256(userId)`, `text.format.strict === true`,
  `max_output_tokens` present, and **none** of `previous_response_id` / `tools` / `stream` /
  `temperature` / `top_p` in the payload;
- outcome mapping: refusal ⇒ `refused/model_refusal`; `incomplete` ⇒ `incomplete` (text never parsed);
  `content_filter` ⇒ `refused`; `5xx` ⇒ 2 calls then `LlmUnavailable`; `401` ⇒ `LlmMisconfigured`,
  1 call; `status:'failed'` ⇒ `LlmUnavailable` **carrying `usage`** so reconcile refunds correctly;
- **sanitizer**: with the complaint embedded in the provider error body, no logger call on any of the
  six failure paths contained any substring of it;
- breaker: opens after 5 consecutive availability failures, mirrors to Redis (observed across two
  processes), then rejects with `LlmBreakerOpen` and no provider call;
- spend guard: reserve writes both counters with a 172,800 s TTL; `reconcile(175)` on a 1,000 reserve
  leaves 175; an overspend `reconcile(1500)` **increments** (honest overspend); a user-budget breach
  releases the reservation and throws `AiDailyTokenBudgetExceeded/429`; content-cache round-trip forces
  `cached:false` in the stored entry and stamps `promptVersion`;
- fail-closed: Redis down ⇒ `AiSpendGuardUnavailable/503` and `RateLimiterUnavailable/503`, both bounded;
- kill switch: `AI_ENABLED=false` ⇒ `AiDisabled/503` in **1 ms** with no Redis, DB or provider contact;
- env guard: `AI_ENABLED=true` with a blank/absent `OPENAI_KEY` refuses to boot; `AI_ENABLED=false`
  boots with no key at all;
- normalization: zero-width/NBSP/CRLF-padded text and clean text yield the **same** hash; the closing
  sentinel (ASCII **and** full-width) is stripped;
- hardened parse: `__proto__` / unknown key / bad enum / array / malformed / >8192 chars / missing
  `durationDays` all ⇒ `AiOutputInvalid/502`, and `Object.prototype` is unpolluted afterwards;
- route registration resolves to exactly `post /complaint-parses` and `get /inferences`.

## Notes / carried-forward risks
- `RED_FLAG_TERMS` is **not clinically validated** and is **English-only** — the Arabic set is owed
  (spec §12.3, §20). Marked `AWAITING CLINICAL REVIEW` in `src/app/ai/red-flag-terms.ts`.
- `AI_ENABLED` defaults to **`false`**: no deployment can spend money by accident. Enabling it requires
  `OPENAI_KEY` or the process refuses to boot (§14.3).
- No Care core path imports `src/app/ai/**` or `src/lib/llm-client/**` (§13.3). Verified by hand today:
  under `src/`, `src/app/ai/**` is imported only by `src/routes.ts` (mount) and `src/lib/di/container.ts`
  (register); `src/lib/llm-client/**` only by `src/app/ai/service/ai.service.ts` and `container.ts`; and
  `import … from 'openai'` appears in exactly **one** file, `src/lib/llm-client/llm-client.ts`. The
  architectural test that keeps it true belongs to /write-tests (case 31).
  - **Note for case 31:** `scripts/purge-ai-inferences.ts` is a **third** importer of `src/app/ai/**`
    (`cost.ts` + the repository). That is required by §15.2 ("SQL stays in the repository layer") and is
    not a core path — the assertion should stay scoped to `src/app/**` / `src/lib/**` as §16.1 words it,
    or explicitly allow `scripts/`.
- **The migration has NOT been run** against any database (out of scope for this pass). `npm run migrate`
  is still owed before manual QA.
- `RED_FLAG_TERMS_VERSION` (`rf-1`) is exported but not yet persisted per row — the spec attributes a
  terms revision through `prompt_version`, so a terms change must bump
  `COMPLAINT_PARSE_PROMPT_VERSION` in the same commit. If per-row terms attribution is wanted
  independently, that is a schema change and a contract decision.
