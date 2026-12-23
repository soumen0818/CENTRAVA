# Contributing to Centrava

Thank you for your interest in Centrava! This guide explains how the project works and how to
take part.

> **Status: pre-alpha, testnet only.** Contributions are welcome under the project's licences
> ([ADR-0013](docs/decisions/0013-licensing.md)): the apps and internal packages are
> **AGPL-3.0-only**; `packages/core`, `packages/sdk`, `packages/stellar` and `contracts/` are
> **Apache-2.0**; the docs are **CC BY 4.0**. Your contribution is licensed under the licence of
> the folder you change. Every commit needs a DCO sign-off (`git commit -s`): with it you certify
> that you wrote the change or have the right to submit it
> ([Developer Certificate of Origin](https://developercertificate.org/)).

## Ways to help

- **Report a bug** or **suggest a feature** with the [issue templates](https://github.com/soumen0818/CENTRAVA/issues/new/choose).
- **Improve the docs**: anything unclear in [`docs/`](docs/) is a bug.
- **Review the design**: architecture decisions live in [`docs/decisions/`](docs/decisions/index.md).
- **Security problems:** never in public issues; see [SECURITY.md](SECURITY.md).

Everyone taking part follows our [Code of Conduct](CODE_OF_CONDUCT.md).

## Development setup

Follow [Getting started](README.md#9-getting-started) in the README. In short:

```bash
pnpm install       # also installs the git hooks
pnpm env:init      # creates .env with random local secrets
pnpm dev:infra     # PostgreSQL + a private Stellar network in Docker
pnpm dev           # all apps
```

More detail, ports and troubleshooting: [local development](docs/engineering/local-development.md).

## How we work

### Branches and pull requests

- One task per branch and pull request, named `type/short-description` (for example
  `fix/webhook-retry-backoff`). Planned work uses the task ID: `feat/P4-T05-processor`.
- Keep pull requests small and focused. Fill in the
  [pull request template](.github/PULL_REQUEST_TEMPLATE.md).
- Behaviour changes update the docs **in the same pull request**. A changed decision gets a new
  ADR that supersedes the old one; accepted ADRs are not edited.
- Pull requests are squash-merged after CI passes and a maintainer approves.

### Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org):

```
<type>(<optional scope>): <lower-case summary>

feat(ledger): reject entries that do not balance per asset
fix(indexer): keep the cursor and raw events in one transaction
docs: explain routing IDs in plain language
```

Types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `style`,
`revert`. A git hook checks the format when you commit, and CI checks it again.

### Developer Certificate of Origin (DCO)

Every commit must be signed off. This certifies that you wrote the change or have the right to
submit it, as described in the [Developer Certificate of Origin](https://developercertificate.org/).
It is a statement, not a cryptographic signature:

```bash
git commit -s -m "fix(api): return 404 for foreign IDs"
# adds:  Signed-off-by: Your Name <you@example.com>
```

The sign-off must match the commit author. Forgot it? `git commit --amend -s` (last commit) or
`git rebase --signoff main` (whole branch).

### Checks

Run everything before pushing:

```bash
pnpm check        # lint + typecheck + unit tests
```

| Check | Tool | Runs |
|---|---|---|
| Formatting and lint | Biome | pre-commit hook (staged files), CI |
| Module boundaries | dependency-cruiser | `pnpm lint`, CI |
| Unused code and dependencies | knip | `pnpm lint`, CI |
| Secrets | gitleaks | pre-commit hook (if installed), CI |
| Commit messages | commitlint | commit-msg hook, CI |
| Types | TypeScript (strict) | `pnpm typecheck`, CI |
| Tests | Vitest | `pnpm test`, CI |
| Security analysis | CodeQL, OpenSSF Scorecard | CI |

## Rules that are never broken

Centrava handles money. These rules come from [CLAUDE.md](CLAUDE.md) and the
[coding standards](docs/engineering/coding-standards.md):

- **Money is integers only** (`bigint`, `NUMERIC(39,0)`, decimal strings in JSON). No floats, no
  rounding.
- **64-bit routing IDs** are `bigint` or strings, never JavaScript `number`.
- **The ledger is double-entry, balanced per asset and immutable.** Corrections are new entries.
- **Tenant isolation:** every API query runs inside `tenantTx` with row-level security; foreign
  IDs return 404.
- **Only allow-listed token contracts** can create deposits (fake-token defence).
- **No secrets** in code, logs, tests or fixtures. `.env.example` holds placeholders only.
- **Non-custodial:** Centrava never holds keys that move funds.
- **Verify library and Stellar APIs** against the installed versions, not memory.
- **Testnet must be obvious** in the UI. No production, audit or compliance claims.

## Adding a dependency

Explain why in the pull request. Prefer well-maintained packages with a compatible license.
pnpm refuses versions published less than a day ago (`minimumReleaseAge`) and blocks install
scripts unless they are explicitly allowed in `pnpm-workspace.yaml`.

## Questions

Open an issue. We are happy to help.
