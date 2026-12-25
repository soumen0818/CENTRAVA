# @centrava/ui

Design tokens and React components for the dashboard and docs
([design system](../../docs/design/design-system.md)).

| | |
|---|---|
| **Status** | Tokens, Tailwind theme, theme switching (P7-T01); primitives and domain components (P7-T02); menu, command and drawer primitives (P7-T03); tables, timeline, times, key numbers and QR codes (P7-T05). |
| **May import** | core (formatting only) ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | internal (`private: true`) |

## What's inside

| Entry | Contents |
|---|---|
| `@centrava/ui` | `colorTokens` (light/dark, the source of truth), `contrastRatio`, `STATUS_VOCABULARY`, amount/address/time formatting, theme-preference helpers, `themeInitScript` |
| `@centrava/ui/brand` | `Logo`, `LogoMark` alone, for apps that use no other component |
| `@centrava/ui/react` | the logo, primitives (`Button`, `Badge`, `Card`, `Input`, `Label`, `Dialog`, `AlertDialog`, `Tooltip`, `Tabs`, `Skeleton`, `Alert`, `CopyButton`, `DropdownMenu`, `Command`, `Sheet`, `Select`), domain components (`StatusBadge`, `AmountDisplay`, `AssetBadge`, `AddressDisplay`, `HashDisplay`, `SecretReveal`, `CodeSnippet`, `ConfirmActionDialog`, `EmptyState`, `ErrorState`, `StaleDataNotice`, `PermissionGate`, `DataTable`, `EventTimeline`, `TimeDisplay`, `QrCode`), `ThemeScript`, `ThemeSwitcher` |
| `@centrava/ui/theme.css` | CSS variables per `data-theme` + Tailwind v4 `@theme` (semantic utilities only) |

## Use in a Next.js app

```css
/* app/globals.css */
@import "tailwindcss";
@import "@centrava/ui/theme.css";
```

```tsx
// app/layout.tsx
<html lang="en" className={`${geist.variable} ${geistMono.variable}`} suppressHydrationWarning>
  <head>
    <ThemeScript nonce={nonce} />
  </head>
  <body>{children}</body>
</html>
```

The fonts must set `--font-geist` and `--font-geist-mono` (see `apps/web/app/fonts.ts`).
Write `bg-surface text-primary border-subtle`, never raw colours: Tailwind's default palette is
removed, so `bg-red-500` does not exist.

## Layout

| Folder | Contents |
|---|---|
| `src/primitives/` | shadcn/ui patterns (MIT) on Radix, restyled with our tokens |
| `src/domain/` | Centrava components (design-system §9) |
| `src/lib/` | pure helpers: `cn`, amount and address formatting, relative time |
| `src/status.ts` | the status vocabulary (labels, icons, tones, explanations) |

See every component in both themes at `/dev/ui` (`pnpm --filter @centrava/web dev`).

## Changing a colour

1. Edit `src/tokens.ts` **and** `src/theme.css` (a test fails if they differ).
2. Run `pnpm test`: every text/background pair is checked against WCAG 2.2 AA in both themes.
3. Update the table in `docs/design/design-system.md` §3.

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm test` | runs tests with Vitest in jsdom (token sync, contrast, theme script, component behaviour with Testing Library) |
