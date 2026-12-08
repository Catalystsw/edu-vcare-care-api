---
title: Care Service — Runbook
owner: care-team
service: care-service
status: stable
diataxis: how-to
last_verified: 2026-08-02
tags: [runbook, operations, on-call, how-to, ai, llm, booking-agent]
related: [service-card, integration-and-resilience, observability, adr-0012, adr-0015]
---

# Runbook — care-service

Operational doc for on-call. Task-oriented; assumes the service is deployed (or run locally per §1).

## At a glance
| | |
|---|---|
| Health check | `GET /api/health` (Postgres + Redis fatal; Identity reachability non-fatal) |
| Hot-path SLO | doctor search < 400ms; two-week slot computation < 300ms |
| DB requirement | PostgreSQL with **`btree_gist`** (overlap exclusion) **and `pgvector` ≥ 0.7** (ICD-10 `halfvec` embeddings) — use the `pgvector/pgvector:pg16` image |
| Alert channel | `#alerts-care` |
| Upstream | Identity (`../vcare-identity-api`) via `/internal/users` — service-token flow |
| Upstream (Phase-2a) | OpenAI Responses API — **only** for `/api/ai/*`; kill-switched, never probed by health (§6) |
| Upstream (Phase-2b) | OpenAI Embeddings API — **only** for `/api/ai/icd10/*`; separately kill-switched, never probed by health (§7) |
| Upstream (Phase-2d) | OpenAI Responses API **with tools** — **only** for `/api/ai/booking-agent/*`; separately kill-switched, up to 4 provider calls per request, never probed by health (§8) |
| Scheduled job | `purge:ai` — daily 03:15 UTC, the 30-day `ai_inferences` retention window (§6.5) |
| One-time job | `ingest:icd10` — loads the ICD-10-CM catalog; re-run per CDC fiscal year (§7.2) |

## 1. Run locally
Prereqs: Node 20+, PostgreSQL 16 (**`btree_gist` and `pgvector` available** — `pgvector/pgvector:pg16`), Redis 7, and a reachable Identity for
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
| `AI_USER_DAILY_TOKEN_BUDGET` | `150000` — **raised from 20,000 for the Phase-2d agent**, whose single turn reserves a worst case of 72,800 (§8.2). At ~1,200 tokens a complaint parse, that is ~125 parses/user/day | `429 AiDailyTokenBudgetExceeded` + `Retry-After` to UTC midnight |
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

---

## 7. ICD-10 (Phase-2b) — embeddings + semantic search

`GET /api/ai/icd10/search` (doctor + admin). Advisory coding suggestions — **nothing here writes to a
medical record**, and no Care core path depends on it. Module: `src/app/ai/icd10/`; provider seam:
`src/lib/llm-client/embeddings.ts`. See [icd10/spec.md](./icd10/spec.md),
[ADR 0013](./adr/0013-vector-store-inside-care.md).

### 7.1 Kill switch and boot requirements

`ICD10_SEARCH_ENABLED=false` (the **default**) returns `503 Icd10SearchDisabled` and performs **zero
I/O** — no Redis, no DB, no provider call. It is **independent of `AI_ENABLED`**: either surface can
be turned off without the other.

`OPENAI_KEY` is required when **either** `AI_ENABLED` or `ICD10_SEARCH_ENABLED` is true; a blank key
with either on **refuses to boot**, deliberately.

**Postgres must ship pgvector.** `docker-compose.yml` and CI both use `pgvector/pgvector:pg16`. On a
plain `postgres:16` the migration fails at `CREATE EXTENSION vector` — loudly, before any table
exists. `halfvec` needs pgvector ≥ 0.7.

### 7.2 The catalog and the ingest job

```bash
npm run ingest:icd10 -- --dry-run            # parse + report only; no writes, no provider calls
npm run ingest:icd10                         # full load: ~98k rows, ~13 min, ~$0.28
npm run ingest:icd10 -- --limit=500          # smoke test
npm run ingest:icd10 -- --year=2027          # a new CDC fiscal-year release
```

- **Run it BEFORE enabling the endpoint** — the kill switch deliberately does not gate ingestion.
- **Raise the timeout and lower the batch for the full run.** The 10s default
  `OPENAI_EMBEDDING_TIMEOUT_MS` is tuned for a single-query request, not a 512-input batch. A real
  run aborted at 15,360/98,186 with `APIConnectionTimeoutError` before this was tuned:

  ```bash
  OPENAI_EMBEDDING_TIMEOUT_MS=60000 npm run ingest:icd10 -- --batch=256
  ```

  The script now retries a failed batch 4× with linear backoff, so transient flakiness no longer
  ends a 15-minute job. The retry lives in the **script**, not in `EmbeddingsClient` — the
  request path stays single-attempt on purpose (a cache miss there is cheap; latency is not).
- **It is resumable and re-runnable.** `chunk_sha256` decides what needs re-embedding, so a crash at
  80% costs the remaining 20%, and a yearly refresh costs cents rather than the full price.
- It **bypasses the per-user spend guard** (there is no user) and reports tokens + estimated cost.
- Downloads are cached in `.icd10-cache/` (gitignored) and checksum-verified.

Verify a load:

```sql
SELECT count(*) FILTER (WHERE embedding IS NOT NULL) AS embedded,
       count(*) AS total, max(release_year) AS year
  FROM icd10_codes;              -- expect 98186 / 98186 / 2026
```

### 7.3 Alerts → actions

| Symptom | Meaning | Action |
|---|---|---|
| `503 Icd10CatalogEmpty` | the ingest job has never completed | **run `npm run ingest:icd10`** (§7.2). This is a distinct code from a provider outage precisely so it routes here |
| `503 Icd10SearchDisabled` | kill switch off (the default) | intended unless someone expected it on — check `ICD10_SEARCH_ENABLED` |
| `503 Icd10SearchUnavailable` | provider down/timeout/rate-limited, or the breaker is open | provider-side; **exact-code lookups still work** throughout. The breaker is separate from the complaint-parse one, so `/ai/complaint-parses` may be fine |
| `503 Icd10SpendGuardUnavailable` | Redis unreachable at reserve | fail-closed by design (ADR 0012). Fix Redis; do not "temporarily" bypass the guard |
| `503 Icd10GlobalTokenBudgetExceeded` | platform daily embedding cap | investigate spend before raising `EMBEDDINGS_GLOBAL_DAILY_TOKEN_BUDGET` |
| `429 Icd10DailyTokenBudgetExceeded` | one caller's daily quota | carries `Retry-After` to UTC midnight. A doctor legitimately hitting 5,000 tokens/day is unusual — check for a script |
| `502 Icd10EmbeddingInvalid` | the provider returned a wrong-width or non-finite vector | check `OPENAI_EMBEDDING_DIMENSIONS` (must be **1536**, matching the `halfvec(1536)` column) |
| Search latency > 400 ms | the query cache is cold or Redis is degraded | the embedding round-trip (~150–300 ms) dominates; kNN is ~5–10 ms. The 24h cache is load-bearing, not an optimization |
| Sparse or EMPTY billable results **while an ingest is running** | expected, transient. The ingest NULLs every embedding during upsert and refills in id order, and an HNSW scan under heavy concurrent `UPDATE` can under-return. Observed live: `q=diabetes` returned 0 billable hits while `includeHeaders=true` (which cannot use the partial index) returned 25 | do not judge relevance during an ingest. Re-check once `SELECT count(*) FILTER (WHERE embedding IS NOT NULL)` equals the row count |
| Results are plausible but consistently WRONG (right chapter, wrong code; nonsense top hits) | **the HNSW graph is degraded** — most likely a bulk load without a `REINDEX`. `EXPLAIN` will still show a healthy Index Scan, so it is invisible from the plan | compare against brute force: `SELECT code, 1-(embedding <=> $1) s FROM icd10_codes WHERE is_billable ORDER BY 2 DESC LIMIT 5`. If it disagrees with the indexed query, run `REINDEX INDEX idx_icd10_codes_embedding_billable;` (~50s) |
| The right code is missing but a near-neighbour is present | `ef_search` too low for this corpus | raise `ICD10_HNSW_EF_SEARCH` (default 200; pgvector's own default of 40 measurably drops answers) |
| Results look plausible but wrong across the board | the model or dimensions changed without a re-ingest | **the cache key includes model+dimensions**, so the cache is safe — but the stored vectors are not. Re-run the ingest after any model change |

### 7.4 Changing the embedding model

Changing `OPENAI_EMBEDDING_MODEL` or `OPENAI_EMBEDDING_DIMENSIONS` **invalidates every stored
vector**. The failure mode is silent: every query still returns ten confident-looking results, drawn
from a different vector space. To change it: update the env, then force a full re-embed —

```sql
UPDATE icd10_codes
   SET embedding = NULL, embedding_model = NULL,
       embedding_dimensions = NULL, embedded_at = NULL;
```

— then re-run `npm run ingest:icd10`. Note the migration hard-codes `halfvec(1536)`, so a different
dimension count also needs a migration.

### 7.5 Known limitation — lay language is not in the source data

`"heart attack"` appears **0 times** in the CDC alphabetic index and **0 times** in the order file;
published synonyms cover only ~7% (inclusion terms) and ~21% (index trails) of codes. The lay →
clinical bridge rests entirely on `text-embedding-3-large`'s own knowledge and is **not validated**
([ADR 0014](./adr/0014-icd10-cm-source-and-lay-term-gap.md)).

If doctors report that plain-language queries miss, that is this limitation — not a bug in the
ranking. `ICD10_MIN_SCORE` (default `0.30`) is an untuned starting value; the remedies, in order, are
tuning it, then a curated lay-term lexicon, then a `pg_trgm` hybrid arm.

---

## 8. Booking agent (Phase-2d) — tool calling

`POST /api/ai/booking-agent/messages` and `POST /api/ai/booking-agent/bookings` (patient-only).
Module: `src/app/ai/agent/`; provider seam: `LlmClient.createWithTools`. See
[booking-agent/spec.md](./booking-agent/spec.md) and
[ADR 0015](./adr/0015-booking-agent-tool-calling.md).

**First thing to know:** **manual booking is completely unaffected by anything in this section.**
`POST /consultations` does not touch this module — the dependency edge is one-way and enforced by an
architectural test. If both are failing, they are unrelated until proven otherwise.

**Second thing to know:** **the model cannot book.** All three tools are read-only, and a
consultation is created only by the confirmation endpoint, which has no LLM in its path. A "the agent
booked something wrong" report is therefore either (a) a bad *suggestion* the patient confirmed, or
(b) not the agent at all. Check the audit trail before assuming (§8.5).

### 8.1 The kill switch

`BOOKING_AGENT_ENABLED=false` (the **default**) makes both endpoints return `503
BookingAgentDisabled` with **no Redis access, no provider call, no row and no audit entry**. It is
read at **boot**, so switching it needs a **restart/redeploy** — there is no runtime toggle. It is
**independent** of `AI_ENABLED` and both ICD-10 switches: turning the agent off leaves complaint
parsing and code search running.

`BOOKING_AGENT_ENABLED=true` with a blank `OPENAI_KEY` **refuses to boot**. So does
`BOOKING_AGENT_MAX_TOOL_CALLS < BOOKING_AGENT_MAX_MODEL_CALLS`.

Use it when spend, a provider incident, or a prompt regression needs the surface gone now. Nothing
else in Care changes.

### 8.2 Budgets and limits are SHARED with complaint parsing

This is the operationally important fact and it differs from ICD-10:

| Control | Env | Shared with |
|---|---|---|
| per-user RPM | `AI_USER_RPM` (6) | `/ai/complaint-parses` — **separate key namespace** (`agent:rpm`), same limit value |
| per-IP RPM | `AI_IP_RPM` (20) | same |
| confirm RPM | `AI_USER_RPM` | its **own** namespace (`agent:confirm:rpm`) so a long chat cannot exhaust it |
| daily token budget | `AI_USER_DAILY_TOKEN_BUDGET` / `AI_GLOBAL_DAILY_TOKEN_BUDGET` | **the same counters** as complaint parsing (`ai:tok:*`) |
| circuit breaker | — | **the same breaker** as complaint parsing (`ai:breaker:state`) |

**Consequences on-call must know:**

- An agent turn reserves a **worst-case turn**, not a call:
  `MAX_MODEL_CALLS × (MAX_OUTPUT_TOKENS + 1400) + MAX_MODEL_CALLS × MAX_TOOL_CALLS × 2000` =
  **72,800 tokens** at the defaults (output + fixed prompt + the tool results that accumulate and are
  re-sent). `AI_USER_DAILY_TOKEN_BUDGET` was raised to **150,000** for exactly this reason. A real
  turn measured 4,700–6,000 tokens and reconcile refunds the difference immediately, so the practical
  limit is dozens of turns/day/user — but only **2 reservations can be in flight at once** for one
  patient, which is what a burst of parallel turns will hit first.
- **Exhausting the AI budget takes complaint parsing down too**, and vice versa. If you raise
  `AI_USER_DAILY_TOKEN_BUDGET` for the agent you are raising it for both. Splitting the counters is
  the first lever if that becomes a problem (ADR 0015).
- **There is no `ai_inferences` row per turn.** Agent spend is visible only in the structured log
  line `Booking agent turn completed` (`totalTokens`, `turns`, `toolsUsed`, `proposed`, `latencyMs`,
  `promptVersion`) and in the shared Redis counters — which cannot attribute spend to a surface. To
  answer *"how much is the agent costing?"* today you must aggregate that log line.

Agent-specific env (deploy-time, §8.1 restart rules apply):

| Env | Default | Effect |
|---|---|---|
| `BOOKING_AGENT_MAX_MODEL_CALLS` | `4` | rounds per turn; **directly multiplies the reservation** |
| `BOOKING_AGENT_MAX_TOOL_CALLS` | `8` | tool executions per turn; must be ≥ model calls; **also multiplies the reservation** |
| _(code constant)_ `TURN_DEADLINE_MS` | `90 s` | the whole-turn wall-clock ceiling — not an env var |
| `BOOKING_AGENT_TIMEOUT_MS` | `20000` | **per model call**, further clamped by the remaining turn budget |
| `BOOKING_AGENT_MAX_OUTPUT_TOKENS` | `800` | per model call; also multiplies the reservation |

### 8.3 Redis keys

| Key | Holds | TTL |
|---|---|---|
| `agent:sess:<sessionId>` | the conversation: history trimmed to the last 24 **spoken** items (`user`/`assistant` only — tool traffic is never persisted), the grounding set (each array capped at 400 entries), the live offer | 30 min, refreshed per turn |
| `agent:prop:<proposalId>` | `{userId, proposal}` — the offer alone, for the confirm path | 10 min |
| `agent:rpm:*` / `agent:confirm:rpm:*` | admission counters | 60 s |
| `ai:tok:*`, `ai:breaker:state` | the **shared** AI budget + breaker (§6.2) | as §6.2 |

Both TTLs are **constants in code, not env vars** — changing them is a code change.

**Sessions fail closed.** If Redis is unreachable, a turn returns `404
BookingAgentSessionNotFound` rather than starting a fresh, ungrounded conversation. That 404 looks
odd for an infrastructure fault and is deliberate: an unmetered, ungrounded agent is worse than an
unavailable one. Check `/api/health` if you see a burst of them.

### 8.4 Triage — symptom → cause

| Symptom | Likely cause | First action |
|---|---|---|
| `503 BookingAgentDisabled` | kill switch off (the default) | intended unless someone expected it on; check `BOOKING_AGENT_ENABLED` (§8.1) |
| `503 BookingAgentUnavailable`, all callers | provider down/timeout, a deterministic provider `4xx` (bad key / unknown model / rejected tool schema), or the **shared** breaker open | check `ai:breaker:state`. If `/ai/complaint-parses` is also failing, it is the shared breaker or the provider, not this module. A `4xx` is a **config** problem |
| **`502 BookingAgentLoopExhausted` rising** | the model is not converging: it hit `MAX_MODEL_CALLS` rounds, `MAX_TOOL_CALLS` tool calls, **or the 90-second turn deadline** without answering | **This is a prompt/cap problem, not a provider incident — that is why it has its own code.** Check the turn log lines for `toolsUsed`: a repeated single tool name means the model is retrying a rejected call (usually a grounding rejection — it is asking for a doctor or slot it was never shown), and the fix is prompt/tool-description work or a bumped `BOOKING_AGENT_MAX_TOOL_CALLS`, not a bigger budget. Raising the caps raises the per-turn **reservation** proportionally (§8.2) |
| `502 BookingAgentOutputInvalid` | truncated turn (`MAX_OUTPUT_TOKENS` too low), or a healthy provider returning neither a tool call nor usable text | raise `BOOKING_AGENT_MAX_OUTPUT_TOKENS` (remember it multiplies the reservation); check `promptVersion` on the failing turns |
| `422 BookingAgentRefused` | the model declined or the provider content-filtered | an outcome, not an error to fix. The refusal text is discarded by design |
| `404 BookingAgentSessionNotFound` in bursts | Redis unreachable on a session read/write (fail-closed), **not** a client bug | check `GET /api/health` and Redis (§8.3). A failed *proposal* write is `503 BookingAgentUnavailable`, not this |
| `404 BookingAgentProposalNotFound` | the 10-minute offer TTL expired, the offer was already confirmed, or the patient got a newer offer | expected; the client should ask the assistant again |
| `409 BookingAgentProposalStale` / `409 SlotUnavailable` on confirm | the start time passed, or someone else took the slot between proposal and confirmation | expected. `SlotUnavailable` is the exclusion constraint doing its job — see §4 |
| `429 AiDailyTokenBudgetExceeded` on the agent | the caller's **shared** AI quota, ~3 turns/day at the defaults | §8.2 before raising anything — it is complaint parsing's quota too |
| `503 AiGlobalTokenBudgetExceeded` | platform-wide AI cap | §6.4. **Both** AI surfaces are affected |
| "The agent booked the wrong thing" | almost always a bad *suggestion* the patient confirmed | the model cannot book (§8, second thing to know). Reconstruct from the audit trail (§8.5) |

### 8.5 Reconstructing what the agent did

Every proposal and every confirmation is audited, scalars only — no patient message, no doctor bio,
no model prose.

```sql
-- every offer the agent made and every one that became a booking
SELECT created_at, action, actor_user_id, entity_id,
       metadata->>'proposalId'  AS proposal,
       metadata->>'doctorId'    AS doctor,
       metadata->>'startsAt'    AS starts_at,
       metadata->>'price'       AS price,
       metadata->>'promptVersion' AS prompt_version
  FROM audit_logs
 WHERE action IN ('agent.booking_proposed', 'agent.booking_confirmed')
 ORDER BY id DESC LIMIT 50;
```

`entity_id` is **NULL** on `agent.booking_proposed` — a proposal is not a row in any table — and is
the consultation's public id on `agent.booking_confirmed`. **This is the only way to tell an
agent-created consultation from a manually-booked one**: the `consultations` row itself is identical
by design.

The conversation is **not** reconstructible: the message text is never persisted, and the session
disappears from Redis within 30 minutes.

### 8.6 When the breaker opens

The breaker is **shared** with complaint parsing (`ai:breaker:state`). While it is open:

- the agent returns `503 BookingAgentUnavailable`, and **no token reservation is taken** — the
  breaker is checked *before* reserve, deliberately, so an outage cannot drain the daily budget;
- `POST /ai/booking-agent/bookings` **still works**: it has no LLM in its path, so a patient holding a
  live offer can still confirm it (within the 10-minute TTL);
- manual booking, search and slots are untouched.

The operator action is the provider-side one (§6.8) — there is no agent-specific breaker to reset.
