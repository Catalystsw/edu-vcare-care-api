---
description: Run the full feature workflow end-to-end (brainstorm → spec → develop → tests → manual-qa → review → fix-loop → docs), asking for a run mode first. Orchestrates the other workflow commands and subagents.
argument-hint: <module-or-feature>
allowed-tools: Task, Read, Write, Edit, Grep, Glob, Bash, AskUserQuestion
disable-model-invocation: true
model: inherit
---

## Feature workflow — End to end

Target: **$ARGUMENTS**

You are the **orchestrator** for the complete workflow. You run each phase in order by doing what the corresponding command does (dispatching the same subagents), keeping the module's `docs/<module>/` artifacts updated throughout. Determine the module slug from the argument first.

### Step 0 — Ask for the run mode (always, before starting)
Use `AskUserQuestion` to ask how to run:
- **Checkpoint (recommended)** — pause for approval after the **spec** is written and after **each review round** before fixing; run the other phases automatically.
- **Autonomous** — run every phase end-to-end with no pauses; only stop for a hard blocker or an unresolved spec Open Question that changes scope.
- **Per-phase** — pause for approval after every phase.

Respect the chosen mode for all pauses below.

### Parallelism (fan out on independent work; stay serial on dependencies — be token-smart)
- **Independent modules** — if the feature decomposes into ≥2 modules with **no shared files and no hard dependency**, run their develop→tests phases **concurrently in isolated git worktrees** (one `flow-developer` per module per worktree), then reconcile (merge worktrees, run `npm run typecheck` on the merged tree once). If module B consumes module A's tables/endpoints, build A first — **serial** on a real dependency.
- **Cross-service feature** — when the topic spans both services (e.g. an integration case: Care → Identity), the **provider** contract is built first (e.g. Identity's `/internal/users` batch + status endpoints), then the **consumer** (Care's hydration/verification call), because the consumer's spec mirrors the provider's `contracts/openapi.yaml`. Coordinate the shared contract through the hub. Drive the two pipelines concurrently only for the parts with no contract dependency.
- **Review phase** — use `/review-code`'s parallel dimension fan-out for any non-trivial module (it self-gates on size).
- Keep everything else (a single small module) inline — do not spawn worktrees or fan out for trivial work.

### Phases (in order)
1. **Brainstorm** — establish context and, if the feature is new/unclear, run the brainstorm interaction and write `docs/<module>/brainstorm.md`. If the user already has a clear brief or spec, you may note it and move on.
2. **Construct spec** — dispatch `flow-spec-author` → `docs/<module>/spec.md`. If it returns Open Questions needing a human decision, ask them regardless of mode (scope-affecting). **[Checkpoint pause here]**
3. **Develop** — dispatch `flow-developer` (build-from-spec): convert spec → `docs/<module>/tasks.md`, then implement in the CLAUDE.md build order, flipping task statuses. Ensure `npm run typecheck` passes.
4. **Write tests** — dispatch `flow-test-author`: unit (mock collaborators) + integration (real DB/Redis/services, no repo/service mocks). Run `npm test` until green.
5. **Manual QA** — dispatch `flow-qa-runner`: CURL every endpoint, record `docs/<module>/manual-qa.md`. If the server is not running, pause and tell the user how to start it (do not launch long-running processes unprompted).
6. **Review + fix loop** — repeat until clean:
   a. dispatch `flow-code-reviewer`. **[Checkpoint pause: show findings before fixing.]**
   b. if it reports remaining findings → dispatch `flow-developer` in `--fix-review` mode to resolve them, then go back to (a).
   c. if it deleted the review file / reported no issues → the module is clean; exit the loop.
   Guard against infinite loops: if the same finding survives **3** fix rounds, stop and escalate to the user.
7. **Update docs** — dispatch `flow-docs-updater` to reconcile spec as-built notes, tasks, and system-design.

### Rules
- Between phases, verify the previous phase actually succeeded (files written, typecheck/tests green) before proceeding — evidence before moving on.
- Keep `docs/<module>/tasks.md` truthful throughout; it is the running record.
- Never skip the testing policy or security rules to make a phase pass.

### GitHub project management + PR (binding — both services use this)
GitHub Issues are the project-management surface; every feature is tracked and shipped on its own branch via a PR. Prefer a **GitHub MCP** server if one is connected; otherwise use the **`gh` CLI**. Repos: Care = `Catalystsw/edu-vcare-care-api`, Identity = `Catalystsw/edu-vcare-identity-api`, hub = `Catalystsw/edu-vcare-hub`.
- **At kickoff** — ensure a tracking **Issue** exists: one **epic issue per user story** with a checklist of its modules, and/or one issue per module (`gh issue create --repo <repo> --title "<US/module>" --body "<scope + acceptance>"`). Record the issue number in the module's `tasks.md`.
- **Branch per unit of work** — never commit the feature to the default branch. `feat/<user-story-or-module>`; if on the default branch, branch first.
- **Commits** reference the issue (Conventional Commits, e.g. `feat(consultations): booking (#12)`); end commit messages with the `Co-Authored-By` trailer.
- **At finish** — open a **PR** for the branch (`gh pr create --repo <repo> --base main --head <branch> --title ... --body "Closes #<epic>, #<module-issues> …"`) so merging auto-closes the issues; the PR body follows the platform PR template and ends with the Generated-with trailer. For a **cross-service** feature (Care ↔ Identity), open the provider PR first and link it in the consumer's issue/PR.
- Prereqs to verify before pushing: the local repo has a remote pointing at the right `Catalystsw/*` repo, and the authenticated GitHub account has push access to that org — surface a blocker rather than guessing.

### Finish
Summarize the whole run: what was built, test results, review outcome (clean / escalated), docs updated, the **issue(s) opened/closed and the PR URL**, and any decisions still owed by the user.

---
### Advanced doc structure (this repo)
Between phases, enforce a **doc-hygiene gate** alongside typecheck/tests: every touched doc has valid frontmatter + fresh `last_verified`, `docs/INDEX.md` has a row for each doc, `docs/service-card.md` matches the built endpoints/deps/events, and `spec.md` does not contradict `contracts/openapi.yaml` (contracts win). Treat these as blockers just like a failing test. See the **Documentation structure** section of `CLAUDE.md`.
