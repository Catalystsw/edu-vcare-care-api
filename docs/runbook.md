---
title: Care Service — Runbook
owner: care-team
service: care-service
status: stable
diataxis: how-to
last_verified: 2026-07-31
tags: [runbook, operations, on-call, how-to, ai, llm]
related: [service-card, integration-and-resilience, observability, adr-0012]
---

# Runbook — care-service

Operational doc for on-call. Task-oriented; assumes the service is deployed (or run locally per §1).

## At a glance
| | |
|---|---|
| Health check | `GET /api/health` (Postgres + Redis fatal; Identity reachability non-fatal) |
| Hot-path SLO | doctor search < 400ms; two-week slot computation < 300ms |
| DB requirement | PostgreSQL with the **`btree_gist`** extension (overlap exclusion constraint) |
| Alert channel | `#alerts-care` |
| Upstream | Identity (`../vcare-identity-api`) via `/internal/users` — service-token flow |
| Upstream (Phase-2a) | OpenAI Responses API — **only** for `/api/ai/*`; kill-switched, never probed by health (§6) |
| Scheduled job | `purge:ai` — daily 03:15 UTC, the 30-day `ai_inferences` retention window (§6.5) |

## 1. Run locally
Prereqs: Node 20+, PostgreSQL 16 (**`btree_gist` available**), Redis 7, and a reachable Identity for
hydration/verification (search still works degraded without it).

```bash
cp .env.example .env     # DATABASE_URL, REDIS_URL, JWT_PUBLIC_KEY,
                         # SERVICE_CLIENT_ID, SERVICE_CLIENT_SECRET, IDENTITY_BASE_URL, file-signing keys
npm install
npm run migrate          # raw-SQL migrations; creates CREATE EXTENSION btree_gist + the exclusion constraint
npm run dev              # starts on PORT
```
If `npm run migrate` fails on the exclusion constraint, the database is missing `btree_gist` —
ensure the extension is installable (`CREATE EXTENSION IF NOT EXISTS btree_gist;`) and re-run.

## 2. Health & first triage
`GET /api/health` names which dependency is down:
- **Postgres/Redis down → 503.** These are fatal; the service cannot serve.
- **Identity down → still 200** (non-fatal). Search degrades to placeholder names — this is expected,
  not an outage of Care.

## 3. Alerts → actions
| Alert | Likely cause | First action |
|---|---|---|
| `CareHealthFailing` | Postgres or Redis unreachable | check DB/Redis connectivity; `GET /api/health` shows which |
| `SearchLatencyHigh` | missing index / cold availability cache / N+1 across doctors | check the plan is index-backed; confirm availability cache is warming; look for per-doctor queries |
| `IdentityHydrationDegraded` | Identity down/slow (Case 2) | **expected to self-heal**; confirm search still returns doctors with placeholder names and booking works; page Identity on-call if prolonged |
| `SuspensionPropagationFailing` | Identity `PATCH …/status=suspended` failing (Case 3) | **safety alert** — a doctor may still hold a live session. Verify retries are firing; escalate to Identity on-call immediately; do not let it silently drop |
| `BookingConflictSpike` | contention on popular slots (`409 SlotUnavailable`) | usually benign (exclusion constraint doing its job); investigate only if paired with errors — see §5 |
| `AuditWriteFailing` | audit store write errors | clinical access fails when audit fails — treat as an incident; check `audit_logs` writability |
| `AiSpendCapReached` | the platform-wide daily token cap (`AI_GLOBAL_DAILY_TOKEN_BUDGET`) was hit — `503 AiGlobalTokenBudgetExceeded` | **expected throttling, not an outage.** Only `/api/ai/*` is affected; every other Care path is untouched. Confirm the spend is legitimate (§6.3) before raising anything — raise the cap only deliberately, and only with the owner named in §6.4 |
| `AiRedFlagRaised` | a complaint parsed as `urgency=emergency` | **there is no automatic human page** — escalation is flag + audit + a `warn` log (`AI red flag raised`, ids/counters only). Nothing here identifies the patient; the actor is in `audit_logs` (`ai.red_flag_escalated`). Note the backstop is **English-only and not clinically validated**, so an Arabic complaint relied on the model alone and a false fire is possible (§6.6) |
| `AiPurgeFailing` | `purge:ai` exited non-zero (DB unreachable, SQL error, bad args) | retention is a privacy commitment (ADR 0011) — re-run by hand (§6.5). Exit `0` on a no-op or a lock-not-acquired run is normal and must not alert |

## 4. Common ops
- **Identity is down — is search OK?** Yes by design (Case 2 degrade). Verify `GET /doctors` returns
  results with placeholder names and `POST /consultations` still succeeds. If booking is failing,
  Identity-down is **not** the cause — check DB/Redis. See
  [integration-and-resilience.md](./architecture/integration-and-resilience.md).
- **Handle a suspended doctor's flagged consultations.** Suspension flags the doctor's future
  consultations for admin follow-up (never auto-cancels). Admins resolve them via the unrestricted
  cancel/reschedule path (`PATCH /admin/...`). Confirm the Identity suspension (Case 3) actually
  landed — sessions must be revoked.
- **Investigate a double-book report.** A true double-book is **impossible** — the `btree_gist`
  exclusion constraint `excl_consultations_no_overlap` prevents two active consultations overlapping
  for one doctor. Confirm the constraint exists (`\d consultations`); a "double booking" is almost
  always two *different* consultation types, a cancelled/rebooked pair, or a display tz confusion
  (doctor-tz vs patient-tz). Reproduce the concurrent case: both inserts cannot commit — one gets
  `23P01` → `409 SlotUnavailable`.

## 5. Escalation
care-team → platform on-call. Cross-service (Identity) issues → Identity on-call
(`../vcare-identity-api`). Suspension-propagation failures are **safety-priority** — escalate
immediately.

## 6. AI (Phase-2a) — LLM complaint parsing

Scope: `POST /api/ai/complaint-parses` and `GET /api/ai/inferences` only. Design detail in
[`docs/ai/spec.md`](./ai/spec.md); decisions in
[ADR 0010](./adr/0010-llm-integration-inside-care.md) / [0011](./adr/0011-no-raw-complaint-text-at-rest.md) /
[0012](./adr/0012-token-budget-reserve-reconcile.md).

**First thing to know:** **no Care core path depends on this module.** Search, booking, schedules,
records and `/api/health` all work while the provider is down — `/api/health` never probes OpenAI, so
a provider outage cannot fail readiness or cause a task replacement. If AI is failing and something
else is also failing, they are unrelated until proven otherwise.

### 6.1 The kill switch
`AI_ENABLED=false` (the **default**) turns the surface off: both endpoints return `503 AiDisabled` in
the shared envelope, with **no Redis access, no provider call, no DB row and no audit entry**. It is
read from the environment at **boot**, so switching it requires a **restart/redeploy** of the tasks —
there is no runtime toggle. Use it when spend, a provider incident, or a prompt regression needs the
surface gone now; nothing else in Care changes.

`AI_ENABLED=true` with a blank or absent `OPENAI_KEY` **refuses to boot** (deliberate — a
misconfigured deploy fails loudly rather than silently 500ing).

> Honest caveat: the kill switch was **not** re-verified during the 2026-07-30 manual-QA run (the
> server could not be restarted). It is covered by the unit and integration suites and by hand
> verification during development (`503 AiDisabled` in ~1 ms with no Redis/DB/provider contact).

### 6.2 Redis keys (all AI state is here)
| Key | Holds | TTL |
|---|---|---|
| `ai:rpm:user:<userId>` / `ai:rpm:ip:<ip>` | admission-control counters (per-minute) | 60 s |
| `ai:tok:user:<userId>:<YYYY-MM-DD>` | the caller's daily token spend | 48 h |
| `ai:tok:global:<YYYY-MM-DD>` | platform-wide daily token spend | 48 h |
| `ai:hash:<sha256>` | the content-hash cache — a validated output, zero-spend replay | 24 h |
| `ai:breaker:state` | the circuit-breaker snapshot, mirrored across instances | = cooldown |
| `ai:catalog:slugs` | the specialty slug list injected into the prompt | 300 s |

`<YYYY-MM-DD>` is the **UTC** date: **budgets reset at UTC midnight**, not in the user's timezone.
The rate limiters and the spend guard **fail closed** — if Redis is unreachable the endpoint returns
`503 RateLimiterUnavailable` / `503 AiSpendGuardUnavailable` rather than making an unmetered call.
Every AI Redis call is bounded at **1 s**, so "fail closed" fails *fast*.

### 6.3 Inspecting spend
```bash
redis-cli get  ai:tok:global:$(date -u +%F)          # platform-wide tokens spent today
redis-cli get  ai:tok:user:<userId>:$(date -u +%F)   # one caller's tokens today
redis-cli get  ai:breaker:state                      # breaker snapshot (open/half-open/closed)
```
```sql
-- the durable answer (Redis is the guard; the table is the record)
SELECT status, count(*), sum(input_tokens + output_tokens) AS tokens
  FROM ai_inferences WHERE created_at >= now() - interval '1 day' GROUP BY status;
```
A counter above the sum of real spend for the day means reservations are in flight (normal) or a
refund was lost to a Redis blip (over-conservative until the 48 h TTL clears — see ADR 0012).

### 6.4 Budgets — values, and who may raise them
| Env | Default | Breach |
|---|---|---|
| `AI_USER_RPM` | `6` | `429 TooManyRequests` + `Retry-After` (window remainder) |
| `AI_IP_RPM` | `20` | `429 TooManyRequests` + `Retry-After` |
| `AI_USER_DAILY_TOKEN_BUDGET` | `20000` (≈16 parses/user/day at ~1,200 tokens) | `429 AiDailyTokenBudgetExceeded` + `Retry-After` to UTC midnight |
| `AI_GLOBAL_DAILY_TOKEN_BUDGET` | `1000000` (≈830 parses/day platform-wide) | `503 AiGlobalTokenBudgetExceeded` |

These are **first-guess defaults set before real usage existed** and are expected to be tuned once
there is traffic.

- **Raising a budget is a deploy-time change** (an env var), and is **care-team's call, with the
  service owner's sign-off for the global cap** — it is the platform's only hard stop on paid spend.
- **Do not raise the global cap to clear an `AiSpendCapReached` alert.** Check first whether the spend
  is legitimate (§6.3): a single user dominating the global counter is an abuse/loop signal, not a
  capacity signal. The per-user budget and the RPM limiters are the right lever there.
- **A temporary, incident-only reprieve** is a manual counter edit —
  `redis-cli set ai:tok:global:$(date -u +%F) <lower value>` — which expires with the day key. Record
  it; it is invisible in any config.
- Enforcement is always **tokens**. `OPENAI_PRICE_PER_1M_INPUT` / `_OUTPUT` are **unverified
  placeholders**, ship at `0`, and feed **only** an `estimatedCostUsd` log field. At `0` that field is
  omitted entirely — **cost estimation is off by design**, which QA confirmed. A wrong price can make
  a log line misleading; it can never cause an overspend. Verify them against current OpenAI pricing
  before trusting any dollar figure.

### 6.5 Retention — the `purge:ai` job
`ai_inferences` rows are **hard-deleted** after `AI_RETENTION_DAYS` (default **30**). This is a
privacy commitment (ADR 0011): even the complaint fingerprint must not outlive the window. The
service itself never deletes and runs **no in-process timer**.

- **Schedule:** an ECS Scheduled Task / k8s CronJob, **daily 03:15 UTC**, running `npm run purge:ai`.
- **CLI:** `npm run purge:ai -- [--days=<n>] [--batch=<n>] [--max-batches=<n>] [--dry-run] [--verbose]`
  — `--days` defaults to `AI_RETENTION_DAYS` and must be ≥ 1 (`--days=0` exits **2**, so the job can
  never empty the table); `--batch` defaults to 1000 (max 10000); `--max-batches` defaults to
  unlimited and is the safety brake for a first large run; `--dry-run` counts without deleting.
- **Exit codes:** `0` success — *including* a dry run, a no-op run, and a run that could not take the
  advisory lock (a cron overlap is not a failure) · `1` unexpected failure (DB unreachable, SQL
  error) · `2` invalid arguments. **Alert on 1 and 2 only** — "0 rows to purge" must never page.
- **Safe to re-run:** the predicate is absolute (`created_at < cutoff`), batches are separate
  statements with `FOR UPDATE SKIP LOCKED`, and a single-runner advisory lock prevents two cron runs
  fighting. Re-running after a crash simply resumes.
- **Verify by hand:**
  ```bash
  npm run purge:ai -- --dry-run --verbose          # count only, no DELETE
  npm run purge:ai -- --days=30 --batch=500        # a real, throttled run
  ```
  The final line is a structured summary: `{days, cutoff, batches, deletedTotal, tokensPurged,
  estimatedCostUsd?, elapsedMs, dryRun}` (`estimatedCostUsd` only when the price envs are non-zero).
- **History:** this script crashed at startup as first shipped (missing `reflect-metadata`), so
  retention could not run. Fixed in commit `fafdeac`. If it ever regresses, the symptom is
  *"tsyringe requires a reflect polyfill"* before any argument is read.

### 6.6 Red flags — what the alert does and does not mean
A parse can be escalated to `urgency=emergency` by the model **or** by a deterministic, server-side
phrase backstop that can only *escalate*, never soften. When it fires you get: the emergency advisory
in the response, an `ai.red_flag_escalated` audit entry, and a `warn` log line. **That is the whole
escalation path — no page, no SMS, no email; there is no notification service.**

Read `AiRedFlagRaised` with these measured limitations in mind:

- **The phrase list is not clinically validated.** It is a best-effort engineering list, marked
  `AWAITING CLINICAL REVIEW` in `src/app/ai/red-flag-terms.ts` and versioned by
  `RED_FLAG_TERMS_VERSION` (`rf-1`) so a clinical revision is attributable.
- **It is English-only.** The Arabic set is **owed, not delivered** — an Arabic-language complaint has
  **no backstop protection at all**, only the model's judgement. QA confirmed this on a textbook
  Arabic cardiac emergency (`backstopMatched: false`).
- **It matches contiguous phrases only.** QA measured both failure directions: a clinically identical
  **paraphrase** ("sharp pain in my chest… short of breath") did **not** match, and an unrelated
  phrase ("hit by a car", about a neighbour's dog) **did** — escalating a common cold to
  `emergency` with the full emergency advisory. Over-caution is the accepted direction, but a patient
  with a cold being told to go to an emergency department is a real product problem.
- A red flag is **never** manufactured from a failure: an invalid or truncated model response stays a
  `502` and is not escalated.

### 6.7 The model pin and its upgrade path
`OPENAI_MODEL` defaults to the **pinned dated snapshot `gpt-5.4-mini-2026-03-17`** (in production
since **2026-07-30**, the Phase-2a manual-QA run). It is pinned, never a floating alias: under a
versioned prompt a floating alias makes a quality regression **un-attributable** — output would change
with no row explaining why. Each row stores the model the provider actually served plus
`prompt_version`, so the pair explains any output.

To upgrade (documented path: **`gpt-5.5`** if parse quality proves insufficient):

1. Change `OPENAI_MODEL` to another **pinned dated snapshot** and redeploy.
2. Bump `COMPLAINT_PARSE_PROMPT_VERSION` **only if the prompt or schema also changed** — that also
   invalidates the content-hash cache, so stale structure is never served.
3. **Record the switch date here.** Model-switch history is the only way to explain a
   before/after difference in `ai_inferences`.
4. Watch for `503 AiUnavailable` with an **error**-level provider log right after the switch: a
   deterministic provider `4xx` usually means an unknown model name or a JSON-Schema keyword the new
   model rejects.

### 6.8 Triage — symptom → cause
| Symptom | Likely cause | First action |
|---|---|---|
| `503 AiDisabled` | the kill switch is off (the default) | intended unless someone expected it on; check `AI_ENABLED` in the task definition (§6.1) |
| `503 AiUnavailable`, all callers | provider down/timeout, a deterministic provider `4xx` (bad key / unknown model / rejected schema), or the breaker open | check `ai:breaker:state`; look for the **error**-level provider log (allow-listed scalars only — status, code, requestId). A `4xx` is a **config** problem, not an outage |
| `503 AiSpendGuardUnavailable` / `RateLimiterUnavailable` | Redis unreachable | this is fail-**closed** working as designed. Fix Redis; the rest of Care degrades rather than 503s, so check `GET /api/health` too |
| `429 AiDailyTokenBudgetExceeded` for one user | that caller's daily quota | normal. `Retry-After` points at UTC midnight (§6.4) |
| `503 AiGlobalTokenBudgetExceeded` | platform cap reached | §6.4 — investigate the spend before raising the cap |
| `502 AiOutputInvalid` / `AiResponseIncomplete` rising | prompt/schema drift, or `OPENAI_MAX_OUTPUT_TOKENS` too low for the responses being produced | check `prompt_version` + `model` on the failed rows; a truncated response is **never** partially parsed |
| `422 AiRefused` | the model declined, or the provider content-filtered | an outcome, not an error to fix. The refusal text is discarded by design |
| `500 AuditWriteFailed` on a parse | the audit write in the persist transaction failed | treat as an incident like `AuditWriteFailing` — nothing committed, and no unaudited AI output was returned |
| Cache-hit rate looks like zero in the logs | a **known logging gap** as of commit `fafdeac`, not a cache failure | a cache hit writes its row and audit entry but returns before the `AI complaint parsed` log line, and that line hard-codes `cached: false` (QA: 28 rows, 9 log lines). Answer it from `ai_inferences.output->>'cached'`, which is always correct. A review fix for this is in flight — re-check the log stream before assuming the gap is still there |
