---
description: Explore intent and scope for a new feature/module, one question at a time, and write a brainstorm brief to docs/<module>/brainstorm.md.
argument-hint: <module-or-feature>
allowed-tools: Read, Write, Edit, Grep, Glob, Bash, AskUserQuestion
disable-model-invocation: true
model: inherit
---

## Phase 1 of the feature workflow — Brainstorm

Target: **$ARGUMENTS**

You are turning a rough idea into a clear brief. This step is interactive and runs inline — do NOT write application code, and do NOT dispatch a subagent.

### Steps
1. **Establish context.** Read `CLAUDE.md`, `docs/system-design.md`, and skim `src/app/` and existing `docs/*/spec.md` so your questions are informed by what already exists. Determine the **module slug** (kebab-case, e.g. `auth-users`, `products-orders`, `notifications`) this feature belongs to — reuse an existing module dir when the feature extends one.
2. **Ask clarifying questions ONE at a time** (prefer `AskUserQuestion`, multiple-choice where possible). Cover: purpose and the user problem, in/out of scope for this iteration, key entities & relationships, the main endpoints/flows, hard constraints (must fit CLAUDE.md — no ORMs, cursor pagination, INT money, JWT-cookie auth), success criteria, and known risks. Stop asking once you can describe the feature without guessing.
3. **Flag conflicts with the guidelines** early: if the idea needs something CLAUDE.md forbids or that the Out-of-scope section defers (payments, queues, websockets, email, password reset), surface it and ask how to proceed rather than assuming.
4. **Write the brief** to `docs/<module>/brainstorm.md` (create the dir if needed):

```markdown
# <module> — Brainstorm

_Date: <today> • Status: brief_

## Problem & purpose
## In scope (this iteration)
## Out of scope
## Key entities & relationships
## Primary flows / endpoints
## Constraints & guideline notes
## Open questions
## Success criteria
```

5. Keep `Open questions` honest — list anything undecided instead of inventing an answer.

### Finish
Summarize the brief in 3–5 lines, give the path, and tell the user the next step is `/construct-spec <module>`.

---
### Advanced doc structure (this repo)
Write `docs/<module>/brainstorm.md` **with frontmatter** (`title, owner, service, module, status, last_verified, tags, related`). Read `docs/INDEX.md` + `docs/system-design.md` + `contracts/` first so scope fits what exists, and note any new endpoint/event that will need a contract change. See the **Documentation structure** section of `CLAUDE.md`.
