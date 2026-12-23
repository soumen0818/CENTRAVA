# Open-Source Governance

> **Status:** Licensing accepted (ADR-0013, 2026-12-23); the rest of this document is a plan

## 1. Licensing (accepted, ADR-0013)

| Component | License | Reason |
|---|---|---|
| `apps/*` (api, indexer, worker, web, docs) | **AGPL-3.0-only** | anyone offering a modified Centrava as a network service must share changes; protects the project from closed re-hosting |
| `packages/sdk`, `packages/stellar`, `packages/core` (bundled into `stellar`), `contracts/*`, `examples/*` | **Apache-2.0** | embedded in *other people's* code, so permissive + patent grant removes adoption friction |
| Other `packages/*` (internal) | AGPL-3.0-only | only used by the apps |
| Docs content | CC BY 4.0 | reusable with attribution |

Each package declares its license in `package.json` (contracts: `Cargo.toml`), and the folder's
`LICENSE` file holds the full text (root `LICENSE` = AGPL-3.0 for everything not listed).
`pnpm lint:licenses` (in `pnpm lint` and CI) verifies the declarations and third-party license
compatibility: permissive only in Apache packages; LGPL, MPL-2.0 and GPL-3.0-compatible licenses
are also allowed in AGPL packages; unknown licenses fail until reviewed. Per-file SPDX headers are
not used for now. *Not legal advice; confirm with counsel before the first stable release.*

## 2. Contribution model

- **DCO (Developer Certificate of Origin)** sign-off (`git commit -s`), enforced by a GitHub App
  or CI check. It is lighter than a CLA and is used by the Linux kernel and many CNCF projects.
  *If a future dual-licensing business model is wanted, a CLA would be needed instead. Decide
  together with ADR-0013.*
- `CONTRIBUTING.md`: setup, standards, commit format, PR process, how to pick issues
  (`good first issue`, `help wanted`).
- `CODE_OF_CONDUCT.md`: Contributor Covenant 2.1, with a private contact address.
- Issue templates: bug, feature request, docs; security issues are redirected to `SECURITY.md`.
- `CODEOWNERS`: founder as owner of everything at first; stricter ownership on `packages/ledger`,
  `packages/stellar`, `contracts/` and `apps/indexer`.
- Decisions: ADRs in `docs/decisions/`. Significant changes start as a GitHub Discussion or
  RFC issue.

## 3. Security policy

`SECURITY.md`: supported versions; report through **GitHub private vulnerability reporting**;
acknowledgement within 72 h; coordinated disclosure (90 days default); safe-harbour statement;
no bug bounty yet. Security fixes are released as patch versions with advisories (GHSA + CVE
where applicable).

## 4. Releases

| Artifact | Versioning | Channel |
|---|---|---|
| Platform (apps) | SemVer `vX.Y.Z`, `0.x` until the mainnet gate | GitHub Releases + container images on GHCR (signed with cosign, SBOM attached) |
| `@centrava/sdk`, `@centrava/stellar` | SemVer via Changesets | npm with provenance |
| Vault contract | SemVer + Wasm hash | GitHub Releases (reproducible build instructions) |
| API | `/v1` + dated `api_version` for payloads | changelog in docs |

`CHANGELOG.md` is generated from Changesets and Conventional Commits. Release notes always
include upgrade and migration steps.

## 5. Project health signals (badges in the README later)

CI status · OpenSSF Scorecard · OpenSSF Best Practices badge (aim for "passing" before 1.0) ·
license · npm version · Discord/Discussions link.

## 6. Community and roadmap

- Public roadmap (GitHub Projects) mirrors `docs/plan/implementation-plan.md` phases.
- GitHub Discussions for Q&A and ideas.
- Funding: consider Stellar Community Fund (SCF) grants for open-source Stellar infrastructure;
  GitHub Sponsors / Open Collective later.
