---
description: Write unit + integration tests for a module by dispatching the flow-test-author subagent. Unit tests mock collaborators; integration tests use the REAL DB/Redis/services and never mock repos or services.
argument-hint: <module>
allowed-tools: Task, Read, Grep, Glob, Bash
disable-model-invocation: true
model: inherit
---

## Phase 4 of the feature workflow — Write tests

Target: **$ARGUMENTS**

1. Confirm the module slug and that its code exists under `src/app/`. If the module is not implemented yet, stop and tell the user to run `/develop <module>` first.
2. **Dispatch the `flow-test-author` subagent** (Task tool, `subagent_type: flow-test-author`) with a prompt that includes:
   - the module slug,
   - the binding testing policy: **unit tests** mock collaborators (repos, services, DB, Redis) and are the only place mocks live; **integration tests** drive real HTTP via supertest against the **real** DB, Redis, services, and repositories and **must not mock repositories or services** — mock only system-external calls; infra-failure scenarios are unit tests; do not add infra mocks to `tests/setup.ts`,
   - instructions to read the **Testing** section of `CLAUDE.md` + `docs/<module>/spec.md` + existing tests first, to cover every business rule and error code, and to specifically test the cursor-pagination `hasMore`/`nextCursor` boundary on the default sort,
   - run `npm test` and iterate until green, then flip the `(tests)` task in `docs/<module>/tasks.md` to `[x]`.
3. Do not write tests yourself — the subagent owns them.

### Finish
Report files added, the `npm test` result, any product bugs the tests uncovered, and the next step: `/manual-qa <module>`.

---
### Advanced doc structure (this repo)
Tests assert behavior **against the contracts** (`contracts/openapi.yaml` status/error codes) — a code/contract mismatch is a failing test, not a doc edit. Any doc the phase touches keeps valid frontmatter with a fresh `last_verified`. See the **Documentation structure** section of `CLAUDE.md`.
