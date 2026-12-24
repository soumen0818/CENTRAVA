# @centrava/ui

Design tokens and React components for the dashboard and docs
([design system](../../docs/design/design-system.md)).

| | |
|---|---|
| **Status** | Tokens, Tailwind theme, theme switching (P7-T01). Components arrive in P7-T02. |
| **May import** | core (formatting only) ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | internal (`private: true`) |

## What's inside

| Entry | Contents |
|---|---|
| `@centrava/ui` | `colorTokens` (light/dark, the source of truth), `contrastRatio`, theme-preference helpers, `themeInitScript` |
| `@centrava/ui/react` | `ThemeScript` (sets the theme before first paint), `ThemeSwitcher` (Light / Dark / System) |
| `@centrava/ui/theme.css` | CSS variables per `data-theme` + Tailwind v4 `@theme` (semantic utilities only) |

## Use in a Next.js app

```css
/* app/globals.css */
@import "tailwindcss";
@import "@centrava/ui/theme.css";
```

```tsx
// app/layout.tsx
<html lang="en" className={`${inter.variable} ${geistMono.variable}`} suppressHydrationWarning>
  <head>
    <ThemeScript nonce={nonce} />
  </head>
  <body>{children}</body>
</html>
```

The fonts must set `--font-inter` and `--font-geist-mono` (see `apps/web/app/fonts.ts`).
Write `bg-surface text-primary border-subtle`, never raw colours: Tailwind's default palette is
removed, so `bg-red-500` does not exist.

## Changing a colour

1. Edit `src/tokens.ts` **and** `src/theme.css` (a test fails if they differ).
2. Run `pnpm test`: every text/background pair is checked against WCAG 2.2 AA in both themes.
3. Update the table in `docs/design/design-system.md` §3.

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm test` | runs unit tests with Vitest (token sync, contrast, theme script, components) |
