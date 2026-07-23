---
description: Manually QA a module's endpoints with CURL against a running server by dispatching the flow-qa-runner subagent; records results in docs/<module>/manual-qa.md.
argument-hint: <module>
allowed-tools: Task, Read, Grep, Glob, Bash
disable-model-invocation: true
model: inherit
---

## Phase 5 of the feature workflow — Manual QA (CURL)

Target: **$ARGUMENTS**

1. Confirm the module slug and that `docs/<module>/spec.md` exists (the QA is checked against the contract).
2. Check the server is up: `curl -s -o /dev/null -w "%{http_code}" http://localhost:${PORT:-3000}/api/health`. If it is not reachable, tell the user how to start it (`npm run migrate` then `npm run dev`, with `.env` configured) and ask whether to proceed once it's up — do not spin up long-running processes unprompted.
3. **Dispatch the `flow-qa-runner` subagent** (Task tool, `subagent_type: flow-qa-runner`) with a prompt that includes:
   - the module slug and the base URL,
   - instructions to exercise every endpoint in the spec with CURL (happy path + validation-failure + auth-failure + not-found/conflict), comparing observed status/error codes against the **spec** (not against 200),
   - handle httpOnly-cookie auth (`-c`/`-b cookies.txt`) and `Idempotency-Key` headers on state-changing calls,
   - record a results table in `docs/<module>/manual-qa.md`, extend `scripts/curl-test-<module>.sh`, redact secrets, and update the `(manual-qa)` task in `docs/<module>/tasks.md`.
4. Do not run the QA yourself — the subagent owns it.

### Finish
Report pass/fail counts, the `manual-qa.md` path, any real failures with a one-line diagnosis, and the next step: `/review-code <module>`.

---
### Advanced doc structure (this repo)
QA is checked against **`docs/<module>/spec.md` + `contracts/openapi.yaml`** status/error codes (not against 200). `docs/<module>/manual-qa.md` carries frontmatter; bump `last_verified` on write and save the repeatable script to `scripts/curl-test-<module>.sh`. See the **Documentation structure** section of `CLAUDE.md`.
