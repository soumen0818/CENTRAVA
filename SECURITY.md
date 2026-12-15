# Security Policy

Centrava is financial infrastructure, so we take security reports seriously and are grateful for
them.

## Project status

Centrava is **pre-alpha** and runs on the Stellar **testnet** only. There are no releases yet, so
the only supported version is the latest commit on `main`. There is no production deployment and
mainnet is disabled.

| Version | Supported |
|---|---|
| `main` (unreleased) | ✅ |
| anything else | ❌ |

## How to report a vulnerability

**Please do not open a public issue, pull request or discussion for a security problem.**

Report it privately through GitHub's
[private vulnerability reporting](https://github.com/soumen0818/CENTRAVA/security/advisories/new)
(repository → **Security** → **Report a vulnerability**).

Please include:

- what is affected (component, file, endpoint, commit);
- steps to reproduce or a proof of concept;
- the impact as you understand it (for example: wrong deposit attribution, ledger imbalance,
  cross-tenant data access, leaked secret);
- any suggested fix.

**Never** include real secret keys, mainnet funds or other people's data in a report. Use testnet
accounts and test data.

## What happens next

| Step | Target |
|---|---|
| Acknowledgement of your report | within **72 hours** |
| First assessment (accepted / need more information / not a vulnerability) | within **7 days** |
| Fix and coordinated disclosure | within **90 days**, sooner for critical issues |

We will keep you updated, agree on a disclosure date with you, and credit you in the advisory
unless you prefer to stay anonymous. Fixes are published as GitHub Security Advisories (with a CVE
where applicable).

## Scope

In scope: the code in this repository: apps, packages, contracts, infrastructure files and CI
configuration. Areas of special interest:

- deposit attribution (routing IDs, W/M addresses, memos) and fake-token defence;
- the double-entry ledger and reconciliation;
- tenant isolation (row-level security, API authorization);
- API keys, webhook signing secrets and authentication;
- supply chain (dependencies, GitHub Actions, Docker images).

Out of scope: the Stellar network and its software, third-party services, social engineering,
physical attacks, denial of service by volume, and findings that need a compromised developer
machine.

## Safe harbour

We will not take legal action against anyone who, in good faith, follows this policy: reports
privately, tests only against their own local or testnet deployment, does not access or change
other people's data, and gives us reasonable time to fix the problem before disclosing it.

## Bug bounty

There is no bug bounty programme at this time.

## Design principles

How Centrava is meant to stay secure (non-custodial design, integer-only money, tenant isolation,
secret handling) is described in [docs/security/](docs/security/).
