---
description: Produce a production-ready module spec at docs/<module>/spec.md by dispatching the flow-spec-author subagent.
argument-hint: <module> [extra context]
allowed-tools: Task, Read, Grep, Glob, Bash
disable-model-invocation: true
model: inherit
---

## Phase 2 of the feature workflow — Construct spec

Target: **$ARGUMENTS**

> ## 🚦 DOC PLACEMENT — SERVICE docs are SCOPED · HUB docs are GENERAL (binding · hub ADR 0004)
> A module spec is a **SCOPED** service doc — it belongs in this repo (`docs/<module>/spec.md`) and covers only this service's module. It must **not** absorb **GENERAL / platform** content (architecture overview, capacity model, deployment topology, NFR/SLO, cross-service ADRs) — that lives in the **HUB** (`../vcare-hub/architecture/`); reference it, never restate it. Test: *would another service need this doc?* YES = hub, NO = service. See [hub ADR 0004](../../../vcare-hub/adr/0004-doc-altitude-split.md).

1. Confirm the module slug from the argument. Check whether `docs/<module>/brainstorm.md` exists (from `/brainstorm`) and whether a `docs/<module>/spec.md` already exists (this may be a revision).
   **Parallel recon (only when the module is cross-cutting or cross-service — be token-smart):** if the spec must reconcile several large sources at once (CLAUDE.md domain rules + `contracts/openapi.yaml` + the **hub** at `../vcare-hub` + a sibling service's contract), dispatch parallel reader subagents (`subagent_type: Explore`), one per source, each returning a tight digest (relevant rules, existing endpoints, the cross-service integration cases that touch this module). Pass those digests into the spec-author prompt so it doesn't re-read everything. For a small single-module spec, **skip this** — the spec-author reads the sources itself.
2. **Dispatch the `flow-spec-author` subagent** (Task tool, `subagent_type: flow-spec-author`) with a prompt that includes:
   - the module slug and any extra context from the arguments,
   - the path to the brainstorm brief if present,
   - an instruction to read `CLAUDE.md` + `docs/system-design.md` + a sibling spec first, and to write `docs/<module>/spec.md`.
3. When it returns, read its summary. If it surfaced **Open questions that need a human decision**, present them to the user (use `AskUserQuestion` if helpful) and, once answered, re-dispatch the subagent to fold the answers in. Do not leave `TBD`/open questions unresolved in a spec marked "Ready for Implementation".
4. Do not write the spec yourself — the subagent owns the file.

### Finish
Report the spec path, a short summary, any decisions still needed, and that the next step is `/develop <module>`.

---
### Advanced doc structure (this repo)
Also require `flow-spec-author` to:
- write `docs/<module>/spec.md` **with frontmatter** (`title, owner, service, module, status, version, last_verified, tags, related, contracts`);
- **mirror `contracts/openapi.yaml`** — contracts are the source of truth; the spec must not contradict them (surface any gap as an Open Question);
- add/refresh the module's row in `docs/INDEX.md` and flag if `docs/service-card.md` needs updating.
See the **Documentation structure** section of `CLAUDE.md`.
