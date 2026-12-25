# ADR-0022: The documentation is shown at /docs of the website

- **Status:** Accepted (2026-12-25)
- **Date:** 2026-12-25

## Context
The documentation is its own Next.js app (`apps/docs`). It had its own address, in development
`localhost:3001`. Visitors who chose "Documentation" left the website for another address, which the founder
found confusing.

## Decision
- `apps/docs` has the base path `/docs`. The website's `proxy.ts` forwards `/docs` and everything below it to the
  documentation server, whose address is `DOCS_URL`. It is read at run time, so one image works everywhere.
- The website removes the `Cookie` and `Authorization` headers before it forwards. The documentation has no use for
  them and never learns who is signed in.
- Without `DOCS_URL`, production links to the documents on GitHub, as before.
- Links to `/docs` are plain links (`SiteLink`): two Next.js apps cannot change pages without a full load.

## Consequences
- One public address, one certificate and no second domain. The two apps stay separate to build and deploy.
- Pages of the documentation pass through the website's server. If that becomes slow, a load balancer can send
  `/docs` to the documentation server directly; the addresses stay the same.
- Both apps now share an origin. The documentation shows only our own content and runs no third-party scripts, so
  this gives nobody new access. That must stay true.

## Alternatives considered
- `rewrites` in `next.config.ts`: Next.js recommends them, but their target is fixed when the image is built.
- Moving the pages into `apps/web`: Fumadocs' styles and ours conflict (Tailwind palettes), and every change of a
  text would build the dashboard.
- `docs.<domain>`: common, but a second address is what we wanted to avoid.
