# Fresh-developer test (P9-T05)

**Date:** 2026-12-25 · **Target:** a credited deposit in under 15 minutes, using only the public documentation.

## Method

An empty Ubuntu 24.04 container with its own Docker, a new user and nothing else installed. The steps are those of
the [quick start](../../apps/docs/content/docs/quick-start.mdx), run as written; the pages were used in a real
browser. The first run used the published commit `dc3103b` and collected the problems. The second run started from
an empty container again and used the fixed version; it found problem 4, which was fixed and tried again there.

An agent did the test, not a person. The times are the computer's: reading, choosing and typing come on top. A test
with a developer who has never seen Centrava is still worth doing before the release.

## Time (second run)

| Part | Time |
|---|---|
| Tools: Node.js, pnpm, Rust, C compiler, Stellar CLI | 3 min 22 s |
| Step 1: clone, install, containers, database, start | 2 min 10 s |
| Step 3: build the contract (3 min: downloads Rust 1.100.1) and deploy the vault | 3 min 6 s |
| Steps 2 and 4: account, organization, customer, test deposit until **Credited** | 16 s |
| **Total from an empty computer** | **8 min 54 s** |

Step 5 (API key and the `curl` commands) took 3 s more. Most of the time is downloading, so it depends on the
connection.

## Problems found and what was done

| # | Problem | Effect | Fix |
|---|---|---|---|
| 1 | Rust needs a C compiler, and no page said so | **Stopped the reader**: the contract build failed after 79 s with "linker `cc` not found" | Listed in every prerequisites table; a command checks all tools first; `scripts/contracts.sh` says at once what to install |
| 2 | The confirmation email was one JSON log line of over 1,000 characters | The link was very hard to find | Development emails are printed as plain text between two lines |
| 3 | The setup guide's "I do not have a vault yet" commands left out the XLM contract, and cloned the repository again | Deploying on a new local network failed | On a local network the commands start in the reader's folder and include the contract |
| 4 | A name typed into "Create your organization" before the page was ready left "Name in URLs" empty | The form refused to continue | The form takes over what was typed before; covered by a test |
| 5 | `pnpm install` ended with "Packages awaiting approval" | A newcomer wonders whether to approve something | The answer (no) is recorded in `pnpm-workspace.yaml` |
| 6 | `local-development.md` started the apps before creating the database | Errors on the first start | Same order as the quick start |
| 7 | The quick start did not say how to stop and continue | Risk of deleting the private network, and the vault with it | New section, tested: after stopping the containers, the network continued and the vault was still there |
| 8 | The documentation described the error for an existing XLM contract, but not its text | Unclear whether to continue | It names `ExistingValue` |
| 9 | Two copies of the repository on one computer share containers and database | Confusing data or failed logins | Troubleshooting entry |
| 10 | A minimal Linux lacks `libatomic1`, which Node.js needs | Node.js does not start | Troubleshooting entry |

Not tested: macOS, Windows (WSL) and ARM computers.
