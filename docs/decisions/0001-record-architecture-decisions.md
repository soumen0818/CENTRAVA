# ADR-0001: Record architecture decisions

- **Status:** Accepted
- **Date:** 2026-12-15
- **Deciders:** Founder, Claude

## Context
Centrava is open source and financial infrastructure. Contributors, auditors and future
maintainers need to know *why* things are the way they are. The spec (§13.1, §19) asks for ADRs.

## Decision
We record every significant technical or product-architecture decision as an ADR in
`docs/decisions/`, using the template in `index.md`. ADRs are immutable after acceptance and
are superseded, not edited.

## Consequences
- A small writing cost per decision; a large saving in onboarding and review.
- Code review rejects PRs that contradict an accepted ADR without a superseding ADR.

## Alternatives considered
- Decisions in issues or chat only: they get lost and are not versioned with the code.
