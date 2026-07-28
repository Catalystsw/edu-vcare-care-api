---
description: Review a module against its spec and CLAUDE.md by dispatching the flow-code-reviewer subagent. Creates a review file with findings, or on re-review verifies resolved findings and deletes the file when the module is clean.
argument-hint: <module>
allowed-tools: Task, Read, Grep, Glob, Bash
disable-model-invocation: true
model: inherit
---

## Phase 6 of the feature workflow — Code review

Target: **$ARGUMENTS**

This command is a self-closing loop: it creates findings the first time, and on later runs it verifies fixes and **deletes the review file once every finding is addressed**.

1. Confirm the module slug. List `docs/<module>/reviews/` to see whether an open review already exists (that determines first-review vs re-review mode — the subagent decides, but note it for the user).
2. **Pick serial vs parallel by size — be token-smart, don't fan out trivial work:**

   **Small change** (≤2 files touched, or <~150 changed lines, or a first tiny module) → dispatch a **single** `flow-code-reviewer` (Task tool, `subagent_type: flow-code-reviewer`) in **lifecycle mode**: read `docs/<module>/spec.md` + `CLAUDE.md` + the module code, then apply the review-file lifecycle:
   - **first review** → write `docs/<module>/reviews/review-<YYYYMMDD-HHMM>.md` with findings by severity as `- [ ] OPEN — …` (each with `file:line`, a concrete failure scenario, a fix, and the test gap); report clean with NO file if there are zero real issues.
   - **re-review** → verify each `- [x] RESOLVED` finding is truly fixed in code (re-open it if not), evaluate `DISPUTED` items, scan for new issues, and **delete the review file iff every finding is verified resolved and nothing new was found**.

   **Non-trivial change** (≥3 files or ≥~150 changed lines) → **fan out**:
   a. Dispatch these `flow-code-reviewer` subagents **in parallel, one per dimension, in "dimension mode"** (each analyzes ONLY its lens and returns findings as text — writes NO file):
      1. **correctness** — wrong results, broken pagination cursors, N+1, transaction gaps, off-by-one, status/error codes vs spec.
      2. **security & authz — run the OWASP Top 10 (2021) as a binding checklist**, mapping each finding to its category: **A01 Broken Access Control** (ownership/RBAC on every endpoint per the permissions matrix, IDOR on `:id` routes, never-trust-`X-User-Id`, service-token boundary + scope, clinical-record access rules), **A02 Cryptographic Failures** (JWT RS256 with NO alg-confusion/`alg:none`, signed/expiring file URLs, secrets only from env), **A03 Injection** (all knex/SQL parameterized, no raw string interpolation), **A04 Insecure Design** (idempotency on booking/reschedule/cancel, the `btree_gist` non-overlap invariant, no enumeration), **A05 Security Misconfiguration** (helmet/CORS, error envelope leaks no stack/internal detail), **A06 Vulnerable Components**, **A07 Identification & Auth Failures** (local JWT validation, service-token flow, timing-safe compares), **A08 Integrity**, **A09 Logging** (NEVER clinical data/diagnoses/notes/PII/tokens in logs — clinical access goes to `AuditLog`), **A10 SSRF** (outbound calls to Identity / video / file providers). Also: cookie/token handling.
      3. **domain rules** — the module's invariants from `spec.md` + `CLAUDE.md` (idempotency, DB exclusion/overlap constraints, append-only records, timezone correctness, cross-service resilience policy).
      4. **performance & data** — every FK indexed, composite index order, no `SELECT *`, migration correctness, hot-path budgets.
      5. **contract & doc drift** — code/`spec.md` vs `contracts/openapi.yaml`; missing/stale frontmatter; a doc absent from `docs/INDEX.md`; a stale `service-card.md`.
   b. **Merge + dedupe** the returned findings (by `file:line` + claim).
   c. **Adversarially verify** every CRITICAL/HIGH finding: dispatch parallel `flow-code-reviewer` subagents in **"verify mode"** — each re-reads the exact code path and either confirms with a concrete failure case or refutes. Drop anything not confirmed. (Skip this for Low/Nit findings — not worth the tokens.)
   d. Dispatch **one** `flow-code-reviewer` in **lifecycle mode** with the verified, deduped findings to apply the same first-review / re-review file lifecycle above (write/verify/delete the single review file).
3. Do not review or edit code yourself — the subagents own the review file and never touch app code. Only ONE subagent (the lifecycle-mode one) ever writes the review file, so parallel dimension runs cannot collide.

### Finish
Report the mode, findings by severity, and the outcome:
- **Findings remain** → tell the user to run `/develop <module> --fix-review`, then `/review-code <module>` again to close them out.
- **File deleted / no issues** → the module is clean; next step is `/update-docs <module>`.

---
### Advanced doc structure (this repo) — extra review dimensions
Besides code-vs-spec, `flow-code-reviewer` also files findings for:
- **Contract drift** — code / `spec.md` disagree with `contracts/openapi.yaml`.
- **Doc hygiene** — missing or stale frontmatter (`last_verified`), a doc absent from `docs/INDEX.md`, or a `service-card.md` that no longer matches the endpoints/deps.
These are `docs`-severity findings in the same review file; the file is still deleted only when everything (code + docs) is verified clean. See the **Documentation structure** section of `CLAUDE.md`.
