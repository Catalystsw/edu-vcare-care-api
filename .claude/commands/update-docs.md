---
description: Reconcile a module's docs with the as-built code by dispatching the flow-docs-updater subagent (spec as-built notes, tasks status, system-design deltas).
argument-hint: <module>
allowed-tools: Task, Read, Grep, Glob, Bash
disable-model-invocation: true
model: inherit
---

## Phase 7 of the feature workflow — Update docs

Target: **$ARGUMENTS**

1. Confirm the module slug and that `docs/<module>/` exists.
2. **Dispatch the `flow-docs-updater` subagent** (Task tool, `subagent_type: flow-docs-updater`) with a prompt that includes:
   - the module slug,
   - instructions to read the module code + migrations as the source of truth and reconcile `docs/<module>/spec.md` (add/refresh an **As-built notes** section for intentional divergences), `docs/<module>/tasks.md` (statuses reflect reality), and `docs/system-design.md` (high-level deltas only),
   - the rule that when docs and code disagree, code wins for docs — but a code/spec contradiction that looks like a bug must be flagged, not edited away.
3. Do not edit docs yourself — the subagent owns them.

### Finish
Report which docs changed and why, plus any code/spec contradictions worth a human's attention. This is the last phase — the module's docs, tests, and review status should now all be consistent.

---
### Advanced doc structure (this repo)
Also require `flow-docs-updater` to reconcile — beyond spec/tasks/system-design —:
- **frontmatter** on every touched doc, `last_verified` bumped to today;
- **`docs/INDEX.md`** rows (added/removed docs, correct Diátaxis lens);
- **`docs/service-card.md`** (deps, owned data, endpoints, emitted events) so the hub sync stays truthful;
- **contract drift** — if code diverged from `contracts/openapi.yaml`, update the YAML (source of truth) and flag it.
- **cross-service drift** — if a `/internal/*` contract, an integration case, or data ownership changed, the subagent updates this repo's card+contract and **reports** that the hub must re-sync (`cd ../vcare-hub && scripts/sync-from-spoke.sh <service-name> ../<this-repo>`) and that the hub's `architecture/landscape.md` / `data-ownership.md` + the sibling service's consumer docs may need a `/system-design` pass. It does not edit the hub or the other repo.
See the **Documentation structure** section of `CLAUDE.md`.
