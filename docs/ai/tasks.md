---
title: "AI module — Tasks (Phase 2a: LLM complaint parsing)"
owner: care-team
service: care-service
module: ai
status: complete
last_verified: 2026-07-31
tags: [module, ai, llm, openai, phase-2a, tasks]
related:
  - spec
  - brainstorm
  - manual-qa
  - ../adr/0010-llm-integration-inside-care
  - ../adr/0011-no-raw-complaint-text-at-rest
  - ../adr/0012-token-budget-reserve-reconcile
  - ../../contracts/openapi.yaml
---

# ai — Tasks

_Source: docs/ai/spec.md (v1.1, approved) • Contract: contracts/openapi.yaml • Updated: 2026-07-31_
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
- [x] (tests) unit §16.1 cases 1–31 + integration §16.2 — **804 unit tests / 55 suites green**
      (whole-repo run, 2026-07-31, after the code-review fixes below; was 781) and **65 integration
      tests** for this module against real Postgres + Redis with an in-process loopback stub for
      OpenAI (a `beforeAll` guard asserts the base URL is loopback and the key is the fake one, so no
      test can spend a real token).
      The suites found and fixed two real defects — the keyset-cursor precision bug (deviation 12)
      and the `purge:ai` boot crash (QA finding F-2). `npm run typecheck` green.
- [x] (review) round 1 — `docs/ai/reviews/review-20260731-0014.md`: 0 critical / 0 high / 3 medium /
      2 low. **All 5 addressed 2026-07-31** (deviations 13–17), each with the test that would have
      caught it. Awaiting re-review; the review file is kept until then. One follow-up is owed
      outside the code: spec §7.3's reservation formula (deviation 13).
- [x] (manual-qa) CURL smoke (§18 step 11, sub-cases a–h) — [manual-qa.md](./manual-qa.md) +
      [`scripts/curl-test-ai.sh`](../../scripts/curl-test-ai.sh). 50 pass / 1 fail / 8 not-verified,
      8 real provider calls, 6 662 tokens. (a) happy path ✅ · (b) schema accepted — no
      `invalid_schema` on any of the 9 provider calls ✅ · (c) injection ✅ · (d) model red flag ✅ ·
      (e) backstop-only red flag ✅ (and a false fire) · (f) over-budget ✅ (429 user / 503 global,
      via a pre-loaded counter — no spend) · (g) `AI_ENABLED=false` **not verified** (the server
      could not be restarted) · (h) `GET /ai/inferences` with real token counts ✅.
      **Three findings — see manual-qa.md:** F-1 malformed JSON ⇒ 500 without `correlationId`
      (repo-wide, pre-existing — **still open**, a Phase-1 cross-cutting fix, out of this module's
      scope); **F-2 `npm run purge:ai` crashes — missing `reflect-metadata`** (**FIXED** in commit
      `fafdeac`: `import 'reflect-metadata'` is now the script's first import, so 30-day retention
      runs); F-3 the red-flag backstop's paraphrase gap / false fires / Arabic gap, now measured —
      **not a code defect and still open as a clinical-content item** (spec §20).
- [x] (docs) contract additions (§17.1), ADRs 0010–0012, service-card, INDEX, runbook, future.md
      — landed 2026-07-31 by /update-docs. `contracts/openapi.yaml` now carries the `ai` tag, both
      operations, every §3.4 status code (200/400/401/403/422/429/500/502/503), `Retry-After` on
      both `429` flavours, and the new `UnprocessableContent` / `ServiceUnavailable` /
      `InternalError` responses; `UpstreamError`'s description was widened to "Identity **or the LLM
      provider**". Also updated: `architecture/{future,api,data-model}.md`, `system-design.md`,
      `INDEX.md`, `service-card.md`, `runbook.md` (a full `## 6. AI (Phase-2a)` section).
      **Owed in the hub (platform-altitude, not editable from here):** the PRD §12 amendment —
      raised as part of the same pass, see the ADR 0010 "Consequences".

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
12. **The keyset cursor carries MICROSECOND precision, taken from SQL text — not from the entity's
    `Date`.** *(Defect found by the test author, confirmed against Postgres, fixed here.)*

    **The bug.** `created_at TIMESTAMPTZ DEFAULT NOW()` stores **microseconds**, but the `pg` driver
    parses `timestamptz` into a JS `Date`, which holds only **milliseconds** — so the microseconds were
    already gone before `last.createdAt.toISOString()` ever ran. Page 2 then asked for
    `(created_at, id) < ('…T09:00:00.456Z', 7)`, and a row at `…09:00:00.456789` compares **greater**
    than that truncated value, so the tuple comparison never reached the `id` tie-break and the row was
    dropped from the caller's own history **permanently**. Measured: 4 rows inside one millisecond,
    `limit=2` ⇒ 2 rows returned, 2 silently lost.

    **The fix** (`repository/ai-inference.repository.ts`): the list projection gains one computed
    column, `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_us`,
    and the cursor is built from **that raw text** rather than from the entity. `AT TIME ZONE 'UTC'`
    pins the rendering to UTC regardless of session timezone, `.US` is the full 6-digit microsecond
    field, and the quoted `T`/`Z` make it an unambiguous ISO-8601 instant.

    **Lossless in both directions**, verified in the test DB across the awkward cases — `.456789`,
    `.123100` (trailing zero), `.000001`, a whole second (`.000000`), `23:59:59.999999`, and under a
    non-UTC session timezone (`Asia/Riyadh`): `to_char(...)::timestamptz = created_at` is `t` for every
    one. The API response is unchanged — `createdAt` in the DTO is still millisecond ISO-8601; only the
    opaque cursor carries the extra precision.

    **Still index-backed.** `EXPLAIN (ANALYZE, BUFFERS)` over 20,000 seeded rows:
    `Index Scan using idx_ai_inferences_requested_by_user_id_created_at`, with
    `Index Cond: ((requested_by_user_id = …) AND (ROW(created_at, id) < ROW(…::timestamptz, …::bigint)))`
    — the row comparison is an **Index Cond, not a Filter**, there is no Sort node, and it read 26
    buffers in 1.4 ms. The casts are on the **parameters**, never the columns (a `created_at::text`
    cast is exactly what would have degraded this to a sequential scan); `to_char` sits in the SELECT
    list only, so it is evaluated for at most `limit+1` rows and cannot affect plan selection.

    **Why full precision rather than keying on `id` alone.** `NOW()` is *transaction-start* time, so
    under concurrency `created_at` is **not** monotonic with `id`: a transaction that began earlier can
    commit its insert later, giving a higher `id` an earlier `created_at`. Ordering by `id DESC` alone
    would therefore diverge from the `created_at DESC, id DESC` order that the spec (§3.2, §8 rule 18),
    the index and the tests all document — trading a visible bug for a silent ordering change. Full
    precision keeps the stated ordering exactly.

    **Also hardened while here:** `decodeCursor` now *validates* the decoded values (ISO-8601 UTC with
    0–6 fractional digits; `id` a safe positive integer) instead of only type-checking them. The
    timestamp is interpolated into a `::timestamptz` cast, so an unvalidated string would have reached
    Postgres and raised a `22007` → **500**, where the contract promises **400 InvalidCursor**.

    **Scope note:** the same `toISOString()` cursor pattern exists in the `audit`, `consultations`,
    `doctors` and `records` repositories, and `lib/http/pagination/cursor-pagination.ts` is worse
    (`String(value)` on a `Date`, giving second precision). Those are real pre-existing Phase-1 issues
    but are **deliberately left untouched** — out of this PR's scope and tracked separately by the
    coordinator.

_Deviations 13–17 come from the round-1 code review (`reviews/review-20260731-0014.md`), fixed
2026-07-31 — not from the original build. Each landed with the test that would have caught it._

13. **The worst-case reservation divisor is SCRIPT-AWARE (2 or 4 chars/token), not the single constant
    of spec §7.3.** *(Code review 2026-07-31, Low #2 — a spec-and-code change; the spec amendment is
    owed by the docs owner.)* §7.3's `ceil((inputChars + instructions.length) / 4)` is the English rule
    of thumb; Arabic — a first-class input (QA case E4) — tokenizes at roughly 2 chars/token, so a
    2,000-character Arabic complaint reserved ~500 tokens against ~700–1,000 actually billed and the
    *boundary* request could push a counter past its cap before `reconcile`'s honest-overspend `INCRBY`
    corrected it. Rule 6 says the budget is never exceeded "including by the boundary request".
    As built: `CHARS_PER_TOKEN_LATIN = 4` / `CHARS_PER_TOKEN_NON_LATIN = 2`, picked per SEGMENT by
    `isMajorityNonAscii` (new, `src/pkg/utils/string.ts`, code-point based). The complaint and the
    instructions (system prompt + injected catalog) are measured separately, so an Arabic complaint is
    not diluted to "majority ASCII" by the English prompt. Over-reserving is the safe direction and is
    refunded by `reconcile` on the provider's real `total_tokens`. **Owed: spec §7.3 must be amended to
    the two-constant formula.**
14. **Provider `usage` is ACCUMULATED across retry attempts.** *(Code review 2026-07-31, Medium.)* The
    client recomputed `usage` per loop iteration, so a `status:'failed'` attempt that reported 400
    tokens followed by a successful retry reporting 500 reconciled on 500 while the provider billed 900
    — the daily counters drifted monotonically LOW, i.e. real spend exceeded what the guard believed.
    As built: `createJson` keeps a running `spent` (folded in immediately after `toUsage`, before any
    branch can `continue` or throw), and `withSpent()` attaches it to an error raised on a later attempt
    so a first attempt's tokens survive a throwing retry. Error messages remain fixed constants.
15. **`rateLimitStrict` is bounded and atomic.** *(Code review 2026-07-31, Medium — the same 40s-hang
    class as deviation 6, on the one Redis seam that had been left unbounded.)* Every call now goes
    through `withTimeout(…, 1s)`, and the counter + window are set in ONE `MULTI`
    (`INCR` + `PEXPIRE … NX`) instead of `INCR` then a conditional `PEXPIRE`. Two defects closed: a
    connected-but-unresponsive Redis parked the request in the FIRST middleware (so none of the bounded
    fail-closed paths behind it were ever reached) instead of returning `503 RateLimiterUnavailable`;
    and an `INCR`-ok/`PEXPIRE`-fails sequence left a key with NO TTL, which only grows — 429-ing that
    caller permanently. `NX` also repairs any key already orphaned without a TTL. Fixed-window semantics
    are unchanged; the fail-OPEN `src/lib/http/rate-limit.ts` is still deliberately untouched.
16. **A content-cache HIT re-resolves AND re-persists the specialty slug.** *(Code review 2026-07-31,
    Medium.)* The hit path spread `{...cached.output, cached: true}`, keeping the cached
    `suggestedSpecialtySlug` and `slugRejected: false` even when the re-resolution returned null — so
    within the 24h TTL a deleted/renamed specialty (or a failed lookup) produced a POST saying
    `suggestedSpecialty: null` and a stored row saying `"dermatology"`, and `GET /ai/inferences` handed
    back an off-catalog slug. As built the hit path builds the output exactly as `settle()` does. Rule 13
    now holds for the persisted row, not only for the response.
17. **One outcome log line serves both success paths (`cached` is real).** *(Code review 2026-07-31,
    Low.)* The hit path returned before the log entirely and the success log hard-coded `cached: false`,
    so spec §10.3's `cached` field could never be `true` and the hit rate was unobservable (QA measured
    28 rows against 9 log lines). As built: a private `logParseOutcome()` called from both paths, with
    `AiParseOutcomeSpend` in `types.ts` (§6). A hit logs zero tokens, the cached model/prompt version and
    no `responseId` — there was no provider call to identify.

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
  architectural test that keeps it true now exists — `tests/unit/ai/architecture.test.ts` (case 31).
  - **Note for case 31:** `scripts/purge-ai-inferences.ts` is a **third** importer of `src/app/ai/**`
    (`cost.ts` + the repository). That is required by §15.2 ("SQL stays in the repository layer") and is
    not a core path — the assertion stays scoped to `src/app/**` / `src/lib/**` as §16.1 words it.
- ~~**The migration has NOT been run** against any database.~~ **Run since 2026-07-30:** manual QA
  applied 18/18 migrations to `care_qa` and verified the table's 16 columns, 4 CHECK constraints and
  5 indexes live (manual-qa.md L1).
- **Open, not closed:** QA finding **F-1** (a malformed JSON body returns `500 InternalError` with no
  `correlationId`, instead of the `400` this module's §3.4 documents) is repo-wide and pre-existing —
  the fix is a Phase-1 cross-cutting change and is deliberately out of this module's scope. The
  contract records the endpoint's intended `400`; the code does not yet honour it for that one input.
- **Pre-existing cursor-precision pattern** in the `audit`, `consultations`, `doctors`, `records`
  repositories and (worse) in `lib/http/pagination/cursor-pagination.ts` is tracked as issue **#22**;
  integration-suite flakiness from leftover `ratelimit:*` keys as issue **#23**. Neither was fixed here.
- `RED_FLAG_TERMS_VERSION` (`rf-1`) is exported but not yet persisted per row — the spec attributes a
  terms revision through `prompt_version`, so a terms change must bump
  `COMPLAINT_PARSE_PROMPT_VERSION` in the same commit. If per-row terms attribution is wanted
  independently, that is a schema change and a contract decision.
