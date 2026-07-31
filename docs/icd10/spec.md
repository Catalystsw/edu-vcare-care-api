---
title: "ICD-10 module — Spec (Phase 2b: embeddings + search · Phase 2c: RAG)"
owner: care-team
service: care-service
module: icd10
status: approved
diataxis: reference
last_verified: 2026-07-31
tags: [module, icd10, embeddings, pgvector, semantic-search, rag, phase-2b, phase-2c, spec]
related:
  - brainstorm
  - tasks
  - ../ai/spec
  - ../architecture/future
  - ../adr/0013-vector-store-inside-care
  - ../adr/0014-icd10-cm-source-and-lay-term-gap
  - ../adr/0010-llm-integration-inside-care
  - ../adr/0011-no-raw-complaint-text-at-rest
---

# ICD-10 — Spec (Phase 2b: embeddings + semantic search)

Tracking issues: **#25** (retrieval), **#26** (RAG). Code: `src/app/ai/icd10/`. Provider seam: `src/lib/llm-client/embeddings.ts`.

## 1. Overview

### 1.1 What the module owns

A doctor writing up a completed consultation types "heart attack" and gets `I21.9 Acute myocardial
infarction, unspecified` back, ranked. That is the whole feature.

- **One table** — `icd10_codes`: the ICD-10-CM FY2026 catalog plus one `halfvec(1536)` embedding per
  code. Public reference data, never clinical, never patient data.
- **One endpoint** — `GET /api/ai/icd10/search`. Doctor + admin only.
- **One operator job** — `npm run ingest:icd10`.

**Retrieval only.** No LLM at request time, no RAG answering, no tool calling. The only provider call
on the request path is a single embedding of the doctor's query.

**Advisory only.** Nothing here writes to a medical record. `medical_records.diagnosis_code` stays a
free `VARCHAR(16)` the assigned doctor sets by hand (CLAUDE.md §13.14), and there is **no foreign
key** between the two tables.

### 1.2 Dependencies

`icd10 → lib/llm-client` (embeddings) and `icd10 → lib/redis` (budget + query cache). **It injects
nothing from any app module** — not specialties, not audit — which makes its edge stricter than the
`ai` parent module's. **Nothing depends on it**; the architectural test in
`tests/unit/ai/architecture.test.ts` enforces this.

### 1.3 A second recorded deviation (ADR 0013)

ADR 0010 named a vector store as the trigger to extract the AI module into a separate service. This
ships inside Care anyway — a deliberate decision recorded in
[ADR 0013](../adr/0013-vector-store-inside-care.md), with a sharpened trigger for next time.

## 2. Database schema

### 2.1 `icd10_codes`

Migration `20260731000000_create_icd10_codes.ts`. Enables the `vector` extension (requires
`pgvector/pgvector:pg16` — plain `postgres:16` fails here, loudly, before any table exists).

| Column | Type | Notes |
|---|---|---|
| `id` | `BIGSERIAL PK` | never exposed — the CODE is the public identifier |
| `code` | `VARCHAR(8) NOT NULL` | dotted published form, `I21.9`; UNIQUE |
| `code_dotless` | `VARCHAR(7) NOT NULL` | `I219`; UNIQUE — the exact-lookup key |
| `description` | `TEXT NOT NULL` | the long description |
| `short_description` | `VARCHAR(120)` | 60-char billing abbreviation; returned, **never embedded** |
| `is_billable` | `BOOLEAN NOT NULL` | false for category headers |
| `chapter_number` / `chapter_desc` | `SMALLINT` / `TEXT` | |
| `section_id` / `section_desc` | `VARCHAR(16)` / `TEXT` | e.g. `I20-I25` |
| `parent_code` | `VARCHAR(8)` | immediate parent |
| `inclusion_terms` / `index_terms` | `TEXT[] NOT NULL DEFAULT '{}'` | published synonyms; frequently empty |
| `chunk_text` | `TEXT NOT NULL` | exactly what was embedded |
| `chunk_sha256` | `CHAR(64) NOT NULL` | the resumability key |
| `embedding` | `halfvec(1536)` | NULL until the embed phase |
| `embedding_model` / `embedding_dimensions` / `embedded_at` | | provenance; a CHECK ties them to `embedding` as a biconditional |
| `release_year` | `SMALLINT NOT NULL` | drives the stale sweep |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | UTC |

**No `deleted_at`** — a documented exception to CLAUDE.md §7, which applies soft-delete to profiles
and records. This is a replaceable published catalog; a yearly release is an idempotent re-run.

**No search-log table**, deliberately (§10.3).

### 2.2 Why `halfvec(1536)`

`text-embedding-3-large` natively emits 3072 dimensions and is Matryoshka-truncated to 1536 via the
API's `dimensions` parameter — which keeps pgvector's plain-`vector` HNSW ceiling (2000) in reach.
`halfvec` (16-bit) then halves the vector component: **301 MB** instead of 603 MB, for a quantization
error far below the score gaps that separate ICD-10 candidates.

**Measured total on a loaded database: 848 MB** — 533 MB heap+TOAST (vectors plus `chunk_text`,
descriptions and the text arrays) and 315 MB of indexes, of which the HNSW graph is 292 MB.

### 2.3 Indexes

| Index | Serves |
|---|---|
| `uq_icd10_codes_code` | identity + the ingest upsert conflict target |
| `uq_icd10_codes_code_dotless` | the exact-code short-circuit |
| `idx_icd10_codes_parent_code` (partial) | sibling expansion |
| `idx_icd10_codes_embedding_billable` — **HNSW, partial**, `halfvec_cosine_ops`, `m=16`, `ef_construction=64` | the hot path |
| `idx_icd10_codes_pending_embedding` (partial) | the ingest resume scan |
| `idx_icd10_codes_release_year` | the stale sweep |

The HNSW index covers **billable rows only** (74,719 of 98,186) and measures **292 MB**.
`includeHeaders=true` falls back to an exact scan — a deliberate ~150 MB saving on a rare path.

## 3. The chunk template

One code = one chunk. No windowing: an ICD-10 entry is already an atomic unit far below the model's
8192-token limit.

**The embedded text is clinical text ONLY** — the description followed by its published synonyms:

```
Acute myocardial infarction, unspecified. Myocardial infarction (acute) NOS. Infarct, infarction, myocardium, myocardial
```

No labels, no code, no chapter, no section, no billability. All of that lives in real **columns**, is
returned in the API response, and drives the `is_billable` filter and the exact-code path — it simply
has no business inside a vector. **This was measured, not assumed** (§3.2).

- **Built by the ingest script only.** The query side embeds the doctor's text verbatim.
- **Synonym tails are capped** (8 inclusion, 6 index) so a few rows cannot carry oversized chunks
  whose length alone skews similarity.
- **Codes with no synonyms** embed as the bare description — ~4 rows in 5.

### 3.1 Measured source coverage (FY2026)

| | Count |
|---|---|
| Total entries | 98,186 |
| Billable | 74,719 |
| With `inclusionTerm` synonyms | 6,806 (7%) |
| With alphabetic-index trails | 20,289 (21%) |
| With chapter/section | **98,186 (100%)** — see §3.3 |

### 3.2 Why the metadata is not embedded (measured, 2026-07-31)

The first version of this template emitted a labelled block:

```
Code: I21.9
Diagnosis: Acute myocardial infarction, unspecified
Chapter: Diseases of the circulatory system (I00-I99)
Section: Ischemic heart diseases (I20-I25)
Parent category: I21
Inclusion terms: …
Billable: yes
```

Every one of those lines is **identical across large families of codes**, so they pulled each chunk
toward a shared centroid: absolute scores collapsed into a ~0.03 band and decoys routinely outranked
the right answer. Live against the real API, `heart attack` returned all-cardiac results but ranked
**I21.9 seventh**, behind `I5A`, `I46.9` and `I25.3`, with every score between 0.31 and 0.36.

Four candidate formats were then evaluated against the **full billable circulatory chapter (1,427
codes)** over 8 lay-phrase queries:

| Format | top-1 | top-5 | MRR |
|---|---|---|---|
| labelled block (original) | 3/8 | 4/8 | 0.490 |
| description only | 2/8 | 5/8 | 0.436 |
| **description + synonyms (chosen)** | 3/8 | **6/8** | **0.507** |
| description + synonyms + section | 3/8 | 5/8 | 0.485 |

`stroke` moved from rank 12 → **1**; `heart attack` from 7 → 3.

**It is not a uniform win, and that is stated rather than smoothed over:** `blood clot in the lung`
regressed from rank 6 → 40. The chunk format is a **second-order effect** — worth getting right, but
it does not by itself make lay-phrase retrieval good. The dominant limitation remains §3.4.

**The eval set itself is not clinically validated.** The expected code for each phrase is engineering
judgement (is "heart attack" `I21.9` or `I21.A9`? is "stroke" `I63.9`?), so these numbers measure
*relative* format quality, not clinical correctness.

### 3.3 Ancestor inheritance (a measured fix)

52% of order-file codes — 31,052 S-codes and 9,876 T-codes, essentially the whole injury chapter —
have **no `<diag>` node of their own** in the tabular XML, because 7th-character extensions are
expressed through `<sevenChrDef>` templates rather than written out. Left alone, those chunks would
carry no Chapter or Section line at all.

Hierarchy is therefore inherited from the nearest ancestor that *does* have a node
(`S52.521A` → `S52.521` → `S52.52` → `S52.5` → `S52`). Chapter and section are properties of a
code's position in the tabular and every ancestor shares them, so this reconstructs the published
value rather than guessing. **`inclusionTerm`s are never inherited** — they are synonyms of one
specific code.

### 3.4 What is NOT in the chunk: lay synonyms

`"heart attack"` appears **0 times** in the alphabetic index and **0 times** in the order file. The
CDC release is written in clinical register throughout. The lay → clinical bridge rests entirely on
the embedding model, is **unvalidated**, and is measured by the eval set in §16.3. See
[ADR 0014](../adr/0014-icd10-cm-source-and-lay-term-gap.md).

## 4. Retrieval

### 4.1 Guard order (load-bearing)

```
kill switch → exact-code → catalog check → query cache → breaker → reserve/embed/reconcile → kNN
```

- **exact-code before breaker and budget** — it needs neither, so it keeps working during a provider
  outage and even mid-ingest.
- **cache before reserve** — a hit spends nothing.
- **breaker before reserve** — an open breaker must never touch the budget.

### 4.2 The exact-code short-circuit

A query matching `^[A-Z][0-9A-Z]{2}\.?[0-9A-Z]{0,4}$` (case- and dot-insensitive, no whitespace) is
answered by an indexed lookup on `code_dotless`, plus its assignable children. **Zero tokens, no
provider call.** A non-billable header is returned only when `includeHeaders=true`, so it never
looks assignable.

A code-shaped query that matches nothing returns an **empty `exact_code` result** rather than
falling through to semantic search: the caller asked a precise question, and a fuzzy list of
lookalike codes is how a wrong code ends up on a record.

### 4.3 The semantic path

`ORDER BY embedding <=> $1 LIMIT $2`, filtered to `1 - (embedding <=> $1) >= ICD10_MIN_SCORE`. The
vector is a **bound parameter** (injection boundary + plan-cache stability); the billable filter is a
**SQL literal**, because Postgres only uses a partial index when the WHERE provably implies its
predicate.

**HNSW is APPROXIMATE, and two settings are load-bearing:**

- **`REINDEX` after every bulk load** (ingest phase 6/6). The migration builds the index on an empty
  table and ingest then inserts 98k rows and updates each twice; the resulting graph returned
  near-random neighbours *while `EXPLAIN` showed a healthy Index Scan*. Measured:
  `type 2 diabetes without complications` → `S91.156S Open bite of toe (0.347)` from the index vs
  `E11.9 (0.773)` from brute force. Rebuilding restored exact parity.
- **`ICD10_HNSW_EF_SEARCH = 200`** (pgvector's default is 40), applied per query with `SET LOCAL`
  inside a transaction so it never leaks across pooled connections. At 40, `stroke`'s true nearest
  neighbour `I63.9` was never visited; at 200 it is rank 1.

`<=>` returns cosine **distance**, so ordering is ascending while the reported score
(`1 - distance`) is descending.

**The score floor matters.** With ~98k codes something is always nearest; without a floor an
unrelated query returns ten confident-looking wrong codes — the worst failure mode for a coding aid,
because it is indistinguishable from a good result.

### 4.4 The query cache

Key: `icd10:q:<model>:<dimensions>:<sha256(normalized query)>`, TTL 24h.

- **Never the query text as a key** — Redis keys are enumerable, and a doctor's query is as
  clinically identifying as a complaint (ADR 0011).
- **Model and dimensions are in the key** — without them, changing either would serve vectors from
  the old space against an index built in the new one: every query still returns ten results, all
  subtly wrong, with nothing in the logs to show it.

**Latency budget:** kNN is ~5–10 ms; the embedding round-trip is ~150–300 ms and dominates. Against
CLAUDE.md §17's 400 ms budget this fits but is tight — the cache is load-bearing, not an
optimization.

## 5b. The RAG layer — `POST /ai/icd10/ask` (Phase 2c)

### 5b.1 Why it exists

Retrieval alone measured **recall@1 = 4/15**: the right code is usually *in* the shortlist but
rarely first, because cosine distance cannot tell "unspecified site" from "STEMI of unspecified
site". The LLM reads all ten candidates and reranks on meaning.

Measured live — retrieval put `I21.3` (STEMI, unspecified site) first; the model chose **`I21.9`**
and explained: *"the note says acute MI and explicitly states the site is not determined"*.

### 5b.2 Flow

```
retrieve (via the search service) → candidates
  ├─ 0 candidates ⇒ answer noneFit WITHOUT calling the model
  └─ else: breaker → reserve(ask) → LLM → GROUND → reconcile
```

Retrieval is delegated to `Icd10SearchService`, so the kill switch, catalog check, query cache,
breaker and embedding budget all apply unchanged. **Nothing retrieved means no LLM call**: there is
nothing to ground an answer in, so generating one could only invent it — and it would cost money.

### 5b.3 Grounding (the whole point)

The prompt tells the model to choose only from the candidates. `groundOutput` **checks it**:

| Check | On failure |
|---|---|
| `recommendedCode` ∈ candidates, or null | **502 `Icd10AskUngrounded`** |
| every `citedCodes` entry ∈ candidates | silently dropped — a stray citation is a presentation flaw, not a safety one |
| `noneFit` and a recommendation are mutually exclusive | recommendation wins; `noneFit` cleared |
| `confidence` when `noneFit` or `clarifyingQuestion` | forced **down** to `low`, never up |

A prompt rule is a request; the check is the guarantee. A plausible, well-formatted code we never
retrieved is exactly the failure this feature exists to prevent.

### 5b.4 What the model may do besides answer

- **Rerank** — pick a lower-scored candidate and say why (`reasoning`).
- **Ask** — `clarifyingQuestion` when the note omits a detail the candidates disagree on (laterality,
  encounter type, acute vs chronic). Measured: for "distal radius fracture" it asked
  *"Is this a right distal radius fracture sequela or an initial encounter?"*.
- **Decline** — `noneFit: true` rather than force a poor match.
- **Cite** — `citedCodes`, each verified.

### 5b.5 Guards

Its **own** kill switch (`ICD10_ASK_ENABLED`), its **own** token budget family (`icd10:asktok:`) and
a tighter RPM (10/min vs search's 30). A RAG call costs ~1,000 chat tokens against a search's ~20
embedding tokens — sharing one counter would let a few ask calls exhaust a doctor's search quota,
taking down the cheap feature to pay for the expensive one.

It also carries a **longer timeout** (`ICD10_ASK_TIMEOUT_MS`, 30s vs the chat default 10s): measured,
a real call timed out at 10s and then succeeded in ~18s. `LlmJsonRequest.timeoutMs` was added so one
global timeout does not have to serve both callers.

The question is **never persisted** — no table, no log line, no cache key (ADR 0011). The ask path
also opts **out** of the query-embedding cache: a 1,000-char clinical note will never repeat, so
caching it buys nothing and would leave a vector derived from clinical text in Redis for 24h.

**Its retrieval leg still spends the SEARCH embedding budget** (`icd10:tok:`), because it retrieves
through the search service. Exhausting `EMBEDDINGS_USER_DAILY_TOKEN_BUDGET` therefore returns
`Icd10DailyTokenBudgetExceeded` from `/ask` — the generation half has its own budget, the retrieval
half does not. The reservation is sized from the actual query length rather than a flat constant, so
a 1,000-char note cannot under-reserve.

**Residual grounding gap, stated rather than hidden:** the prose scanner requires a dotted code or
>=4 characters, so a hallucinated **bare three-character** code in prose (`I10` when it was not
retrieved) is not caught. Catching it would mean rejecting ordinary text like "vitamin B12", trading
a rare safety gap for a frequent availability one.

## 5. API contract

`GET /api/ai/icd10/search?q=<text>&limit=<1..100>&includeHeaders=<bool>`

Middleware: `authenticate` → `restrictTo('doctor','admin')` → `rateLimitStrict` (user) →
`rateLimitStrict` (ip) → controller. No idempotency (a GET writes nothing), no audit write (it
touches no record).

```json
{ "success": true, "data": {
  "query": "heart attack", "mode": "semantic", "count": 2,
  "results": [
    { "code": "I21.9", "description": "Acute myocardial infarction, unspecified",
      "shortDescription": null, "isBillable": true,
      "chapter": "Diseases of the circulatory system (I00-I99)",
      "section": "Ischemic heart diseases (I20-I25)", "sectionId": "I20-I25",
      "parentCode": "I21", "inclusionTerms": ["Myocardial infarction (acute) NOS"],
      "score": 0.8712 }
  ] } }
```

`mode` is `exact_code` | `semantic`. It is exposed because the two fail differently: `exact_code` is
deterministic and either right or empty; `semantic` is a suggestion that can be confidently wrong.
A UI that cannot tell them apart cannot present them honestly.

## 6. Business rules (unit-tested)

1. A bare code is answered lexically, spending **zero tokens**.
2. A code-shaped query with no match returns empty — never a semantic fallback.
3. A category expands to its **billable** children; a header is withheld unless asked for.
4. Non-billable codes are excluded by default.
5. Results below `ICD10_MIN_SCORE` are dropped in SQL.
6. `limit` is clamped to `ICD10_MAX_LIMIT`.
7. The kill switch short-circuits before any Redis, DB or provider access.
8. The breaker is checked before reserving; an open breaker never touches the budget.
9. A cache hit spends nothing and takes no reservation.
10. The reservation is reconciled in `finally`, including on failure, including usage carried on a
    failed provider call.
11. An empty catalog raises a **distinct** error from a provider outage.
12. The query text is never persisted, logged, or used as a cache key.
13. An unusable vector is a 502; every availability/config failure is one 503.
14. Vectors are re-sorted by the provider's `index` — a permuted batch would attach every vector to
    the wrong code.

**RAG layer (Phase 2c):**

15. `recommendedCode` must be one of the retrieved candidates, or null — anything else is a 502.
16. **The prose is checked too**: any code-shaped token in `answer` or `reasoning` that was not
    retrieved is a 502. The doctor reads the prose and may copy from it.
17. A non-billable category header is never returned as `recommendedCode`.
18. Citations outside the retrieved set are dropped, not fatal — a stray citation is a presentation
    flaw, and losing a good recommendation over it is the worse trade.
19. Code matching is normalization-insensitive (`i21.9`, `I219`, `I21.9` all resolve), returning the
    canonical published form.
20. `noneFit` and a recommendation are mutually exclusive; the recommendation wins.
21. Confidence is forced **down** (to `low`) when `noneFit` or `clarifyingQuestion` — never up.
22. Zero retrieved candidates ⇒ answer `noneFit` with **no provider call**.
23. Over-length `answer`/`reasoning` is rejected, never truncated — a cut can land mid-code.
24. The ask path opts **out** of the query-embedding cache: a clinical note is not a search term.
25. Ask spend uses its own counters (`icd10:asktok:`) and its own rate-limit keys
    (`icd10:ask:rpm:`), so neither surface can exhaust the other.

## 7. Spend guard

Reserve-worst-case (120 tokens) → embed → reconcile-actual, **fail closed** on Redis error. Separate
key namespace (`icd10:`) and separate budgets from complaint parsing (ADR 0013), so a burst of code
searches cannot exhaust a patient-facing feature's budget.

Asymmetry, inherited from ADR 0012: **fail closed on reserve, best-effort on refund.** A lost refund
costs an over-conservative day that the TTL clears; a lost reserve costs unmetered spend.

## 8. Error codes

| Code | HTTP | Meaning |
|---|---|---|
| `Icd10SearchDisabled` | 503 | `ICD10_SEARCH_ENABLED=false` |
| `Icd10CatalogEmpty` | 503 | ingest never completed — **run `npm run ingest:icd10`** |
| `Icd10SearchUnavailable` | 503 | provider down / timeout / rate-limited / breaker open |
| `Icd10SpendGuardUnavailable` | 503 | Redis unreachable at reserve |
| `Icd10GlobalTokenBudgetExceeded` | 503 | platform daily cap |
| `Icd10DailyTokenBudgetExceeded` | 429 | caller's daily cap (+ `Retry-After` to UTC midnight) |
| `Icd10EmbeddingInvalid` | 502 | provider returned an unusable vector |
| `ValidationError` | 400 | `q` missing / outside 2–200 chars; or `question` outside 10–1000 |
| **RAG layer** | | |
| `Icd10AskDisabled` | 503 | `ICD10_ASK_ENABLED=false` |
| `Icd10AskUnavailable` | 503 | chat provider down / breaker open — distinct from the search code so a client knows `/search` still works |
| `Icd10AskDailyTokenBudgetExceeded` | 429 | the caller's daily **assistant** quota (separate counter from search) |
| `Icd10AskUngrounded` | 502 | the model named a code outside the retrieved set — in `recommendedCode` **or in its prose** — or returned unusable output |
| `Icd10AskOutputInvalid` | 502 | healthy provider, unusable payload |
| `Icd10AskRefused` | 422 | the model declined, or the provider content-filtered |
| `Icd10SearchDisabled` | 503 | reachable from `/ask` only if search is disabled — which boot validation now prevents |

## 9. Security

- **Doctor + admin, deny-by-default.** Admins are included because the catalog is public reference
  data, not clinical content — this does not touch the admins-never-read-clinical-notes rule.
  **Patients are excluded**: a diagnosis-code picker invites self-diagnosis.
- **403, not 404** — the 404-not-403 rule covers cross-owner access to a sensitive resource, and this
  resource has no owner.
- **No audit write** — every clinical-record *access* is audited (CLAUDE.md §15); this touches no
  record.
- **The query is never persisted** anywhere: no table, no log line, no Redis key. It lives in memory
  for the request, becomes a sha256, and is gone (ADR 0011 extended).
- Both rate limiters **fail closed** — an endpoint that spends money must not become unmetered when
  Redis blinks.

## 10. Failure policy

| Failure | Behavior |
|---|---|
| `ICD10_SEARCH_ENABLED=false` | 503, zero I/O |
| Provider down / breaker open | 503; exact-code lookups still work |
| Redis down | reserve fails closed → 503; cache degrades to a miss |
| Catalog not ingested | 503 `Icd10CatalogEmpty`; exact-code still works |
| Provider returns a bad vector | 502; nothing written |
| `ICD10_ASK_ENABLED=false` | 503 `Icd10AskDisabled`; `/search` unaffected |
| Chat provider down / breaker open | 503 `Icd10AskUnavailable`; `/search` still works (separate breaker) |
| Model names an unretrieved code | 502 `Icd10AskUngrounded`; nothing shown to the doctor |
| Ask budget exhausted | 429 `Icd10AskDailyTokenBudgetExceeded`; `/search` still works |

**No Care core path depends on this module**, so every row above is contained to `/ai/icd10/*`.
`/api/health` never probes the provider.

## 11. Environment

| Var | Default |
|---|---|
| `ICD10_SEARCH_ENABLED` | `false` |
| `OPENAI_EMBEDDING_MODEL` | `text-embedding-3-large` |
| `OPENAI_EMBEDDING_DIMENSIONS` | `1536` (max 2000 — pgvector's HNSW ceiling) |
| `OPENAI_EMBEDDING_TIMEOUT_MS` | `10000` |
| `OPENAI_EMBEDDING_PRICE_PER_1M` | `0` (observability only; placeholder) |
| `EMBEDDINGS_USER_DAILY_TOKEN_BUDGET` | `5000` |
| `EMBEDDINGS_GLOBAL_DAILY_TOKEN_BUDGET` | `200000` |
| `ICD10_SEARCH_USER_RPM` / `ICD10_SEARCH_IP_RPM` | `30` / `120` |
| `ICD10_MIN_SCORE` / `ICD10_MAX_LIMIT` | `0.3` / `25` |
| `ICD10_HNSW_EF_SEARCH` | `200` (pgvector default 40 loses correct answers — §4.3) |
| `ICD10_ASK_ENABLED` | `false` — **requires `ICD10_SEARCH_ENABLED=true`, enforced at boot** |
| `ICD10_ASK_CANDIDATES` | `10` (retrieval recall@10 is 13/15, so 10 is the honest floor) |
| `ICD10_ASK_MAX_OUTPUT_TOKENS` | `700` |
| `ICD10_ASK_TIMEOUT_MS` | `30000` (chat default 10s measurably times out on this call) |
| `ICD10_ASK_USER_RPM` | `10` |
| `ICD10_ASK_USER_DAILY_TOKEN_BUDGET` | `30000` |
| `ICD10_ASK_GLOBAL_DAILY_TOKEN_BUDGET` | `500000` |

`OPENAI_KEY` is required when **any** of `AI_ENABLED`, `ICD10_SEARCH_ENABLED` or `ICD10_ASK_ENABLED`
is true. `ICD10_ASK_ENABLED=true` additionally requires `ICD10_SEARCH_ENABLED=true` — the ask path
retrieves through search, so enabling it alone would boot cleanly and fail every request.

## 12. The ingest script

```
npm run ingest:icd10 -- [--year=2026] [--limit=N] [--batch=512] [--dry-run]
```

Phases: **download** → **parse** → **upsert** → **embed** (only `WHERE embedding IS NULL`) →
**sweep** stale rows → **REINDEX** the HNSW graph (mandatory, ~50s — see §4.3).

- **The kill switch does not gate ingestion** — an operator must load the catalog *before* enabling
  the endpoint.
- **Resumable**: `chunk_sha256` decides whether a row needs re-embedding, so a crash at 80% costs the
  remaining 20%, and a yearly refresh costs cents rather than the full ~$0.28.
- **Bypasses the per-user guard** (there is no user) but reports tokens and estimated cost.
- The order file is **authoritative** for which codes exist: the tabular has only ~46,881 `<diag>`
  nodes against 98,186 entries, so driving the catalog from it would silently drop half of
  ICD-10-CM.

## 13. Testing

- **Unit** (`tests/unit/icd10/`, 77 tests): the chunk template, code normalization, all three
  parsers against small inline fixtures, ancestor inheritance, and the service's guard order and
  failure mapping with every collaborator mocked.
- **Integration**: real Postgres + pgvector + Redis, seeded with real code rows carrying
  deterministic stub vectors; only the OpenAI HTTP call is mocked (system-external — permitted by
  CLAUDE.md §12).
- **Retrieval eval** (`manual-qa.md`): a fixed lay-phrase set run against the **real** API. This is
  the honest check on §3.4, and it is not a CI test.

## 14. Open questions

1. **Does the lay → clinical bridge actually work?** Unresolved until the §13 eval set runs. If
   recall is poor, ADR 0014's curated-lexicon option is the first remedy.
2. **`ICD10_MIN_SCORE = 0.30` is a starting value**, not a tuned one — the eval set should set it.
3. **The hub PRD §12 amendment is owed.** Phase 2b lands inside Care, which contradicts the
   platform-altitude PRD. That is a **hub PR** (CLAUDE.md §22 — this repo must not edit hub docs by
   hand).
4. **Integration tests and manual QA are pending live infra** (a pgvector Postgres and a real API
   key), matching the Phase-1 status of the rest of the service.
