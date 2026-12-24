# @centrava/web

The dashboard (operations console), Next.js 16. Port 3000. Testnet only for now.

| | |
|---|---|
| **Status** | App shell, sign-in, sign-up, password reset, invitations and the setup guide (P7-T04); overview, deposits, customers, balances and outflows (P7-T05); quick start, destinations, API keys, webhooks and event log (P7-T06); organization, members, security and audit log (P7-T07); automated accessibility checks on all of them (P7-T08). Reconciliation and exceptions are placeholders until P8. |
| **May import** | ui, schemas, core, sdk ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Design** | [Information architecture](../../docs/design/ux-and-information-architecture.md) · [design system](../../docs/design/design-system.md) · [ADR-0015](../../docs/decisions/0015-nextjs-dashboard-same-origin-proxy.md) |

## How a page is served

1. **`proxy.ts`**: no session cookie → `/sign-in?next=<page>`.
2. **`app/(app)/[org]/[env]/layout.tsx`**: asks the API for the session, the member's organizations
   and their permissions. Unknown or foreign organization → 404.
3. **`components/shell/`**: testnet banner, sidebar, switchers, ⌘K menu, indexer health.
4. **Data** is fetched in the browser through `/api/v1/…` (`lib/api-proxy.ts`), with the page's
   organization and environment on every call (`useShell().client`).

The web server holds no secrets and never talks to the database.

## Configuration

| Variable | Meaning |
|---|---|
| `API_URL` | The API's internal URL. Required in production; `http://localhost:4000` in development. Read at request time, so one image fits every deployment. |
| `API_PUBLIC_URL` | Where your customers' servers reach the API, shown in the quick start's commands. Optional: without it, production shows a placeholder to fill in (never the internal `API_URL`), and development shows `API_URL`. |

In production, run it behind an edge proxy that sets `X-Forwarded-For`, and name this server in the
API's `TRUST_PROXY` ([security controls](../../docs/security/security-architecture.md#5-application-security-controls)).

## Commands

```bash
pnpm --filter @centrava/web dev        # needs the API running
pnpm --filter @centrava/web test
pnpm --filter @centrava/web build
pnpm test:e2e                          # from the repository root; builds and starts the whole stack
```

`/dev/ui` shows every component (development only). In app code, import local files without an
extension (`./navigation`): Turbopack does not map `.js` to `.ts`.
