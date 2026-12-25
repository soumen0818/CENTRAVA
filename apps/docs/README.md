# @centrava/docs

The public documentation site: concepts, guides, the API reference and the error catalogue. Built with
Next.js and [Fumadocs](https://fumadocs.dev). Visitors read it at `/docs` of the website:
in development http://localhost:3000/docs. The website forwards to this server on port 3001 (ADR-0022).

| Path | What it is |
|---|---|
| `content/docs/` | The pages, in MDX. `meta.json` sets the order of the menu |
| `content/docs/errors.mdx` | **Generated** by `pnpm api:contract` from the error catalogue. Do not edit |
| `lib/source.ts` | All pages: the content above, and one page per API operation |
| `lib/api-document.ts` | Which operations the API reference shows: those an API key may use |
| `scripts/check-links.ts` | `pnpm docs:links` (after `pnpm build`): every link and `#section` must exist |

## Writing

- Write for someone who does not know Centrava, in short and plain sentences. Internal design documents stay in
  [`docs/`](../../docs/).
- Describe only what works today, and say plainly what does not. No claims about audits or production use.
- Link to pages with their address, without `/docs` (`/concepts/ledger`; the prefix is added), and to the repository with its full GitHub address.
- The commands in `quick-start.mdx` are run by a browser test (`apps/web/e2e/docs-quick-start.spec.ts`), which finds them
  by section heading. If you rename a section, change the test too.

## Good to know

- The colours in `app/globals.css` copy the design tokens; a test keeps them equal.
- Search runs on this server. The site loads nothing from other hosts and sets no cookies.
- There is no "try it" form on purpose: an API key does not belong in a documentation page.
