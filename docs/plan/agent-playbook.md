# Agent Playbook

> **Audience:** Claude (or any coding agent) implementing Centrava. Humans are welcome to read it.
> **Purpose:** consistent, safe, reviewable execution of `implementation-plan.md`.

## 1. Before starting any task

1. Read `CLAUDE.md`, this playbook, and the task's row in the implementation plan.
2. Read every doc the task touches (architecture, data model, API, design). If the task touches
   money, the indexer or decoding, also re-read `ledger-and-reconciliation.md` §1 and
   `indexer-and-processing.md` §2.
3. Check `docs/decisions/index.md` for ADRs affecting the area. Never contradict an accepted ADR
   silently.
4. Check that dependencies (`Depends` column) are done.
5. If something in the docs is ambiguous, wrong, or blocked by a founder decision: **stop and
   ask** with a concrete recommendation. Never invent product behaviour that docs do not cover.

## 2. While working

- **One task per branch and PR**, named `type/P#-T##-short-name`, e.g.
  `feat/P4-T05-processor`. Large tasks may be split into several PRs with suffixes.
- **Tests first for the money path** (`packages/ledger`, `packages/stellar`, `apps/indexer`,
  idempotency, RLS): write the failing test from the AC, then implement.
- **Verify external APIs against installed versions.** Before using any Stellar SDK, soroban-sdk,
  Better Auth, Drizzle or Next.js API, read the installed package's type declarations or official
  docs for the pinned version. Do not rely on memory. Record surprises in
  `docs/research/verification-log.md`.
- **Never** use floating point for amounts, never pass 64-bit IDs as JS numbers, never log
  secrets, never bypass `tenantTx` in the API, never UPDATE/DELETE ledger rows, never advance a
  cursor outside TX1.
- Keep commits small and conventional. Run `pnpm check` before each commit.
- If you deviate from a doc, update the doc in the same PR. If you change a decision, write a
  superseding ADR.
- Prefer boring, explicit code over abstractions. Do not add dependencies without a reason
  written in the PR description. Check license compatibility (Apache packages must not depend on
  GPL/AGPL code).

## 3. Finishing a task

PR description template:

```markdown
## Task
P#-T## — <title> (link to plan row)

## What and why
<summary; decisions made; deviations from docs and the doc updates included>

## Acceptance criteria
- [x] AC 1 — evidence (test name / screenshot / log)
- [x] AC 2 — …

## Tests
<new tests; how to run; results>

## Security & data checklist (if relevant)
- [ ] permission declared · [ ] tenant scope · [ ] input validated · [ ] audit logged
- [ ] no secrets in logs · [ ] no floats in money paths · [ ] migrations reviewed

## Learning note for the founder
<1–5 sentences explaining any new concept used in this PR, in plain language>
```

Then: CI green → founder review → squash merge → update the task status in the plan (✅ + PR
link) if the founder wants status tracked in-repo.

## 4. Teaching the founder (standing instruction)

The founder wants to learn while building. In each PR and in chat summaries:
- Explain **new concepts** in plain, simple English, with a short concrete example from our code.
- Add any recurring concept to `docs/learning/concepts-explained.md`.
- Prefer "here is why we chose X over Y" over just "I did X".

## 5. Escalate (stop and ask) when

- A founder decision (⚑) is still open and the task depends on it.
- A P0 finding contradicts the architecture.
- A test reveals a possible correctness problem in the money path that the docs do not cover.
- An external dependency is unmaintained, has a license problem, or has a known vulnerability
  without a fix.
- Any action would publish, deploy, spend money, or contact third parties.

## 6. Never do without explicit founder approval

Push to `main` directly; publish packages; make the repository public; deploy to production;
enable mainnet; create cloud resources that cost money; rotate production secrets; delete data;
send emails to real people; apply to grants or programs on the founder's behalf.
