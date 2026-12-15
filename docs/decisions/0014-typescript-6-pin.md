# ADR-0014: Pin TypeScript 6.0.x until NestJS supports TS 7

- **Status:** Proposed
- **Date:** 2026-12-15

## Context
TypeScript 7.0 (native Go compiler) is `latest` on npm (7.0.2). The NestJS CLI (12.0.15)
depends on `typescript ~6.0.2`. NestJS relies on legacy decorators and `emitDecoratorMetadata`.

## Decision
Pin `typescript@6.0.x` across the monorepo. Re-evaluate when NestJS officially supports TS 7.
Tests use Vitest with `unplugin-swc` to emit decorator metadata.

## Consequences
- We miss TS 7's faster type-checking for now.
- One TypeScript version everywhere, so no split toolchains.

## Alternatives considered
- TS 7 for frontend packages, 6 for backend: two toolchains in one monorepo; confusing.
