# Centrava

**The infrastructure behind every transaction.**

Centrava is an open-source **deposit intelligence and reconciliation platform**, starting with
Stellar. It helps businesses that receive blockchain deposits to:

- **attribute** each deposit to the right customer automatically;
- **record** it exactly once in an append-only, double-entry ledger;
- **notify** their application through signed webhooks; and
- **reconcile** internal customer balances against assets actually held on-chain.

Route → Detect → Verify → Attribute → Record → Notify → Reconcile → Investigate

> **Project status:** Planning (pre-code) · Testnet-only when the first release ships.
> Centrava does not hold customer funds and makes no production-readiness, audit or compliance
> claims. See [`docs/discussion/spec-review.md`](docs/discussion/spec-review.md).

---

## Documentation

The [`docs/`](docs/) folder is the engineering source of truth. The original research lives in
[`Centrava_Master_Specification.md`](Centrava_Master_Specification.md). Where the two disagree,
`docs/` wins, and every disagreement is explained in
[`docs/discussion/spec-review.md`](docs/discussion/spec-review.md).

### Where to start

| You are | Read in this order |
|---|---|
| **The founder / product owner** | `docs/discussion/spec-review.md` → `docs/product/vision.md` → `docs/plan/implementation-plan.md` → `docs/learning/concepts-explained.md` |
| **The implementing agent (Claude)** | [`CLAUDE.md`](CLAUDE.md) → `docs/plan/agent-playbook.md` → `docs/plan/implementation-plan.md` → the docs linked from the current task |
| **A new contributor** | `docs/product/vision.md` → `docs/architecture/overview.md` → `docs/engineering/repository-structure.md` → `docs/engineering/local-development.md` |
| **A security reviewer** | `docs/security/threat-model.md` → `docs/security/security-architecture.md` → `docs/architecture/vault-contract.md` |

### Map

```
docs/
├── discussion/
│   └── spec-review.md                 ← corrections to the research + decisions needing the founder
├── product/
│   ├── vision.md                      ← why Centrava exists, who it is for, how it is different
│   ├── prd-mvp.md                     ← MVP requirements, user stories, acceptance criteria
│   └── glossary.md                    ← every domain term, defined once
├── architecture/
│   ├── overview.md                    ← system context, processes, trust boundaries, data flow
│   ├── stellar-integration.md         ← CAP-84 / CAP-67, addresses, events, RPC, verified SDK APIs
│   ├── indexer-and-processing.md      ← ingest pipeline, cursors, idempotency, replay, backfill
│   ├── ledger-and-reconciliation.md   ← double-entry ledger, account model, reconciliation math
│   ├── data-model.md                  ← PostgreSQL schema (tables, keys, constraints, RLS)
│   ├── vault-contract.md              ← Soroban vault design and security
│   └── webhooks.md                    ← event catalogue, Standard Webhooks signing, retries, SSRF
├── api/
│   ├── api-guidelines.md              ← REST conventions: ids, errors, pagination, idempotency
│   ├── api-reference-draft.md         ← resources and payloads (pre-OpenAPI draft)
│   └── sdk.md                         ← TypeScript SDK design
├── design/
│   ├── ux-and-information-architecture.md ← navigation, flows, page specs, UI states
│   ├── design-system.md               ← tokens (WCAG-corrected), typography, components
│   └── brand.md                       ← name, voice, logo brief, trademark checklist
├── security/
│   ├── threat-model.md                ← STRIDE threat model and mitigations
│   └── security-architecture.md       ← authn, authz/RBAC, API keys, secrets, audit
├── engineering/
│   ├── tech-stack.md                  ← every technology, pinned version, and why
│   ├── repository-structure.md        ← monorepo layout and module boundaries
│   ├── coding-standards.md            ← conventions for TS, Rust, SQL, git, reviews
│   ├── testing-strategy.md            ← test pyramid, tools, required test suites
│   ├── local-development.md           ← how the dev environment will work
│   └── open-source-governance.md      ← license, contribution, security policy, releases
├── operations/
│   ├── environments-and-deployment.md ← testnet / mainnet, hosting, CI/CD, secrets
│   └── observability-and-runbooks.md  ← logs, metrics, alerts, incident runbooks
├── decisions/                         ← Architecture Decision Records (ADRs); index.md = list + template
├── plan/
│   ├── implementation-plan.md         ← phased plan with task IDs and acceptance criteria
│   └── agent-playbook.md              ← how the agent executes tasks safely and consistently
├── learning/
│   └── concepts-explained.md          ← plain-language teaching notes for every new concept
└── research/
    ├── verification-log.md            ← what was verified, from which source, on which date
    └── p0-report.md                   ← Phase 0 testnet proof: results, surprises, GO/NO-GO
```

Phase 0 evidence (scripts, spike contracts, raw RPC fixtures) lives in
[`spikes/p0-protocol-proof/`](spikes/p0-protocol-proof/).

### Documentation conventions

- **Status labels.** Every ADR has a status: `Proposed`, `Accepted`, `Superseded` or `Rejected`.
  ADRs that need a founder decision are marked **⚑ Founder decision** and are listed in
  `docs/discussion/spec-review.md`.
- **Verified vs assumed.** Facts about Stellar, SDKs and third-party tools carry a verification
  date in `docs/research/verification-log.md`. Anything not yet verified is marked
  **(verify in P0)**, which points at the protocol-proof phase of the plan.
- **Normative words.** *MUST*, *MUST NOT*, *SHOULD* and *MAY* follow RFC 2119.
- **Diagrams** use Mermaid, which GitHub renders natively.
- **Change control.** If code deviates from a doc, update the doc in the same pull request. If you
  change a decision, write a new ADR that supersedes the old one. Never silently edit an
  accepted ADR.

---

## Getting started

There is no code yet. Once Phase 1 of the plan lands, this section will contain the quick start
(`pnpm install`, `docker compose up`, `pnpm dev`). The planned setup is described in
[`docs/engineering/local-development.md`](docs/engineering/local-development.md).

## Contributing, security and license

- Contribution guide, code of conduct and security policy: planned in Phase 1. See
  [`docs/engineering/open-source-governance.md`](docs/engineering/open-source-governance.md).
- Report vulnerabilities privately. **Do not open public issues for security problems.** A
  `SECURITY.md` with the reporting channel will be added in Phase 1.
- License: **to be decided** (see ADR-0013 in [`docs/decisions/`](docs/decisions/)).
