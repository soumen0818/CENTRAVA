## Task

<!-- P#-T## — title (link to the plan row), or the issue this closes: "Closes #123" -->

## What and why

<!-- Summary, decisions made, deviations from the docs and the doc updates included. -->

## Acceptance criteria

- [ ] AC 1 — evidence (test name / screenshot / log)

## Tests

<!-- New or changed tests, how to run them, results. -->

## Security and data checklist

<!-- Tick what applies; write "n/a" for the rest. -->

- [ ] permission declared · [ ] tenant scope (`tenantTx`, 404 for foreign IDs) · [ ] input validated · [ ] audit logged
- [ ] no secrets in code, logs or fixtures · [ ] no floats in money paths · [ ] migrations reviewed
- [ ] new dependencies explained below (why, license, maintenance)

## Learning note

<!-- 1–5 sentences explaining any new concept in this PR in plain language. -->

---

- [ ] My commits follow Conventional Commits and are signed off (`git commit -s`, see CONTRIBUTING.md).
- [ ] `pnpm check` passes locally.
