---
title: "ADR 0012: AI spend is bounded in tokens by a reserve→reconcile guard that fails closed"
owner: care-team
service: care-service
status: accepted
date: 2026-07-31
diataxis: explanation
last_verified: 2026-07-31
tags: [adr, decision, ai, llm, cost, redis, rate-limiting, resilience]
related: [adr-0010, adr-0011, observability, operations]
---

# ADR 0012 — AI spend is bounded in **tokens**, by a two-phase reserve→reconcile guard that fails closed

- **Status:** Accepted • **Date:** 2026-07-31 • **Deciders:** care-team

## Context
`POST /ai/complaint-parses` is the first endpoint in the platform where **serving a request costs
money per request**, and the amount is not known until after the provider answers. Every other Care
endpoint costs CPU and a DB round-trip; this one costs tokens, and a runaway loop, an abusive caller,
or a prompt bug can spend an unbounded amount before anyone notices.

Three candidate controls were on the table.

**1. A request-count quota** ("6 parses per user per minute, 200 per day"). Cheap and familiar, but a
*poor spend proxy*: a 15-character complaint and a 2,000-character complaint against a 2,356-character
system prompt differ several-fold in cost, and a prompt or model change moves the cost per request
without touching the quota. A count-based cap is calibrated to a cost it does not measure, so it
silently drifts from its own intent.

**2. A post-hoc token counter** (add `usage.total_tokens` to a daily counter after each call, reject
once the counter is over the cap). Simple and exact for spend already incurred — and structurally
unable to stop the request that crosses the line. At `counter = cap − 1` the next request is admitted
and may cost 1,200 tokens; the budget is discovered to be blown *after* it is blown. With concurrency
the overshoot multiplies by the number of in-flight requests. A cap you can only detect having passed
is a reporting metric, not a guard.

**3. Reserve the worst case, then reconcile to actual.** More moving parts, but the only option where
the boundary request is rejected *before* the provider is called.

## Decision
Enforce spend in **tokens**, with a two-phase **reserve → reconcile** algorithm over Redis counters,
and **fail closed**.

**Reserve** — before any provider call, in one `MULTI`, `INCRBY` both the global and the per-user
day counter by the worst case, with `EXPIRE … NX` (48h) so the TTL is armed once and never extended:

```
worstCase = tokenCeiling(complaint) + tokenCeiling(instructions) + OPENAI_MAX_OUTPUT_TOKENS
```

`tokenCeiling` is a deliberately pessimistic characters-per-token estimate (a **cheap** divisor, so
the estimate errs **high** — under-reserving is the direction that breaks the budget). The
`instructions` term covers the system prompt **and the injected specialty catalog**, which are billed
input too: omitting them (as an earlier draft did) makes the "worst case" systematically short and
turns a hard ceiling into a soft one. Evaluate the returned totals **global first, then
user**: a global breach is `503 AiGlobalTokenBudgetExceeded` (a service-side condition, not the
caller's fault), a user breach is `429 AiDailyTokenBudgetExceeded` with `Retry-After` to the next UTC
midnight. Either way **both** reservations are released and **no provider call is made**.

**Reconcile** — always, in a `finally`, so every reserve is reconciled exactly once:

- success / refusal / truncation: `delta = worstCase − actual`; refund the overshoot, or `INCRBY` the
  difference when the provider billed *more* than the worst case (honest overspend — e.g. cached or
  reasoning tokens).
- provider error or a breaker trip mid-flight: refund everything except what `usage` reports consumed
  (the client returns `usage` on failure outcomes precisely so this stays truthful).

**Placement matters.** The reservation lives **in the service**, not in middleware — after the kill
switch, the breaker check and the content-hash lookup, and inside the same `try/finally` as the
provider call. A reservation taken in middleware in front of `idempotency()` is never reconciled when
a cached response is replayed (likewise on a content-cache hit), so the daily budget would drift down
permanently. Admission control (RPM) *does* stay in middleware, so abusive traffic is rejected before
any work.

**Asymmetric failure policy — fail closed on reserve, best-effort on refund.** A Redis error at
reserve is `503 AiSpendGuardUnavailable` and no provider call; a Redis error during reconcile is a
`warn` and the request's own outcome is unchanged. The worst case of a lost refund is an
over-conservative remainder of the day, which the 48h TTL clears. The worst case of a lost reserve is
unmetered spend. The same posture drives `rateLimitStrict`, the fail-**closed** sibling of the
existing fail-open limiter: an endpoint that spends money must not become unmetered when Redis blinks.

**Money is never the unit of enforcement.** `OPENAI_PRICE_PER_1M_INPUT/_OUTPUT` exist only to log an
estimated cost and default to `0` ("estimation off"). A stale or wrong price can make a *log field*
misleading; it cannot cause an overspend.

## Consequences
- ➕ The budget is never exceeded, **including by the boundary request** — it is rejected at reserve,
  not discovered afterwards, and concurrent requests each reserve before racing.
- ➕ The unit of the cap is the unit of the bill, so it stays meaningful across prompt and model
  changes.
- ➕ Redis outage, provider outage and breaker-open all resolve to a clean, typed `503` with a
  correlation id, never to silent unbounded spend.
- ➕ Verified live in manual QA (2026-07-30, with the then-current single `/4` divisor): a reservation
  of exactly `ceil((133 + 2356)/4) + 600 = 1223` appeared on both counters mid-flight and reconciled
  to the real `689 + 49 = 738`; across the whole run the
  global counter equalled the sum of real token counts over every row — every reserve reconciled, none
  left at worst case, none double-counted.
- ➖ More moving parts than a counter: a `MULTI`, a release path, a reconcile path and a `finally` that
  must be correct on **every** exit — including thrown exceptions. This is the module's most
  intricate code and carries the most unit tests.
- ➖ Requests are charged their worst case *while in flight*, so a burst can be rejected against
  reservations that will be mostly refunded seconds later. This is deliberate over-caution, and it
  makes the effective concurrent capacity lower than the nominal budget suggests.
- ➖ Redis is now on the critical path of this endpoint in a fail-closed way: a Redis blip is a `503`
  here, where the rest of Care degrades. That is the intended trade for a paid path.
- ➖ Budgets reset at **UTC midnight**, not in the user's timezone — simple and auditable, but a user
  in UTC+3 sees their quota reset at 03:00 local. Recorded in the runbook.
- ➖ A content-cache hit is served even when the caller's daily budget is exhausted (the hash lookup
  precedes reserve). Correct — a zero-spend answer needs no budget — but it means the budget guards
  provider-bound work only.

## Alternatives considered
- **Request-count quota only.** Kept, but only as *admission control* (`AI_USER_RPM` / `AI_IP_RPM`),
  where its job is to stop abusive traffic cheaply — not as the spend cap, which it cannot measure.
- **Post-hoc token counter.** Rejected: lets the boundary request overshoot, and the overshoot scales
  with concurrency.
- **Enforce in dollars.** Rejected: it makes correctness depend on a hard-coded price table that goes
  stale silently. Prices stay an observability-only log field.
- **Provider-side spend limits only.** A useful backstop, but account-wide, coarse, delayed, and it
  cannot express "this user's daily quota" or return a typed `429` to the caller.
