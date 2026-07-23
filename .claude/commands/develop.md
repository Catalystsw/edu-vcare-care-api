---
description: Implement a module from its spec by dispatching the flow-developer subagent — converts spec to tasks.md first, then builds task by task, updating status. Pass --fix-review to address open code-review findings instead.
argument-hint: <module> [--fix-review]
allowed-tools: Task, Read, Grep, Glob, Bash
disable-model-invocation: true
model: inherit
---

## Phase 3 of the feature workflow — Develop

Target: **$ARGUMENTS**

1. Parse the arguments: the module slug, and whether `--fix-review` is present.
2. Preconditions:
   - Default mode requires `docs/<module>/spec.md` to exist. If it is missing, stop and tell the user to run `/construct-spec <module>` first.
   - `--fix-review` mode requires an open review file under `docs/<module>/reviews/` (one with `- [ ] OPEN` findings). If none exists, tell the user the module is already clean.
3. **Dispatch the `flow-developer` subagent** (Task tool, `subagent_type: flow-developer`) with a prompt that includes:
   - the module slug and the selected mode (build-from-spec vs `--fix-review`),
   - instructions to read `CLAUDE.md` + `docs/<module>/spec.md` first,
   - in default mode: **convert the spec into `docs/<module>/tasks.md` before coding**, follow the CLAUDE.md build order (Implementing a new module), and flip each task `[ ] → [~] → [x]` as it goes, persisting `tasks.md` after each transition;
   - in `--fix-review` mode: address each finding in the newest open review file and flip it to `- [x] RESOLVED — <what changed>` (do not delete the file);
   - run `npm run typecheck` before finishing and not mark tasks done while it fails.
4. Do not implement code yourself — the subagent owns the changes and the task file.

### Finish
Report tasks completed, files changed, the typecheck result, and anything blocked. Next step: `/write-tests <module>` (or, after a review, `/review-code <module>` to verify and close it out).

---
### Advanced doc structure (this repo)
Also require `flow-developer` to:
- give `docs/<module>/tasks.md` frontmatter and keep it truthful (`[ ]→[~]→[x]`, build-order steps);
- build **against the contracts** (`contracts/openapi.yaml` are the source of truth — change the YAML first if a shape must change, then regenerate types);
- update `docs/service-card.md` when endpoints / deps / owned data / emitted events change (the hub re-syncs it);
- record any non-trivial design decision as a new `docs/adr/NNNN-*.md` (append-only);
- bump `last_verified` on any doc it touches.
See the **Documentation structure** section of `CLAUDE.md`.
