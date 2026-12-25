# Design System

> **Status:** Tokens, theme switching and fonts implemented (P7-T01); components in P7-T02 ·
> **Implementation:** `packages/ui` (shared shadcn/ui-based components) + Tailwind CSS v4 `@theme` tokens · **Accessibility target:** WCAG 2.2 AA
> **Direction (spec §15.1):** premium fintech, restrained and modern. Quality cues from Stripe,
> Linear, Ramp and Vercel, **without copying** their designs.
> **Redesigned 2026-12-25 ("Petrol").** The founder chose it from three samples, with Geist as the font. It
> replaces the navy and emerald palette and Inter of spec §15.2 and §15.5.

## 0. What makes it look like Centrava

1. **One colour with a job.** Petrol marks what you can act on and what is measured. Everything else is ink on
   quiet grey-greens. Green, amber and red only ever mean a status.
2. **Structure is felt, not seen.** Thin light edges, no shadows on the page, no gradients, no glow. Only things
   that float (menus, dialogs) have a shadow.
3. **The double rule.** Accountants draw a double line under a total that has been checked. We draw it under the
   difference between the network and the ledger, and nowhere else.
4. **Amounts lead.** The largest thing on a page is a number that matters, with its asset.

## 1. Token architecture

Three layers. Components use only **semantic** tokens, never raw hex values (spec §15.7).

```
primitive  (brand palette, raw values)  →  semantic (role-based, per theme)  →  component (rare overrides)
petrol: #0B5A63                             --accent                             --button-primary-bg
```

Tokens are defined as CSS custom properties, switched by `data-theme="light|dark"` on `<html>`,
and exposed to Tailwind v4 through `@theme inline`. The theme preference (`light`, `dark` or
`system`) is stored per user and applied before first paint to avoid a flash.

## 2. Brand palette (primitives)

| Primitive | Value | Use |
|---|---|---|
| Petrol | `#0B5A63` | the brand colour: primary buttons, links, charts, the mark on light |
| Petrol bright | `#3FA7B0` | the same roles on dark |
| Ink | `#0E2225` | text on light, the upper half of the mark |
| Mist | `#EAF2F1` | text on dark, the upper half of the mark on dark |

Petrol lies close to green. So that nobody confuses "ours" with "good", success is a yellower green (hue about
136°, petrol about 186°), and a status always has an icon and a word as well.

## 3. Semantic tokens: corrected for WCAG AA

Contrast ratios were computed 2026-12-25. "Text" tokens are ≥ 4.5:1 on the surfaces they sit on.
"Border-strong" (form controls) is ≥ 3:1 (WCAG 1.4.11).

### 3.1 Light theme

| Token | Value | Notes / contrast |
|---|---|---|
| `bg-canvas` | `#F5F7F6` | the page |
| `bg-sidebar` | `#FFFFFF` | the menu |
| `bg-surface` | `#FFFFFF` | cards, tables, fields |
| `bg-elevated` | `#ECF0EF` | hover, code, table heads |
| `text-primary` | `#0E2225` | 16.48 surface · 14.34 elevated |
| `text-secondary` | `#56686A` | 5.86 surface · 5.10 elevated |
| `border-subtle` | `#DFE6E5` | dividers and card edges only (decorative) |
| `border-medium` | `#CBD6D5` | edge of secondary buttons (their label names them, so 3:1 is not needed) |
| `border-strong` | `#748788` | fields, checkboxes: 3.77 surface · 3.29 elevated |
| `accent` | `#0B5A63` | focus ring, chart bars, lower half of the mark: 7.90 surface · 6.88 elevated |
| `accent-tint` | `#E0EFF0` | the open page in the menu, information |
| `chart-muted` | `#B5D6D9` | bars beside the one under the pointer |
| `success-text` | `#25733A` | 5.85 surface · 5.09 elevated · 5.10 on its tint |
| `success-tint` | `#E6F3E6` |  |
| `warning-text` | `#855300` | 6.49 surface · 5.65 elevated · 5.80 on its tint |
| `warning-tint` | `#FCF1DC` | also the testnet band |
| `danger-text` | `#B4232F` | 6.52 surface · 5.67 elevated · 5.62 on its tint |
| `danger-tint` | `#FCEAEA` |  |
| `info-text` | `#0B5A63` | links and information: 7.90 surface · 6.88 elevated · 6.69 on `accent-tint` |
| `brand-panel` / `-text` / `-muted` | `#083A40` / `#F2F8F7` / `#A9C6C9` | the panel beside sign-in: 11.57 · 6.87 |
| `button-primary-bg / fg` | `#0B5A63` / `#FFFFFF` | 7.90 |
| `button-success-bg / fg` | `#25733A` / `#FFFFFF` | 5.85 |
| `button-danger-bg / fg` | `#B4232F` / `#FFFFFF` | 6.52 |

### 3.2 Dark theme

| Token | Value | Notes / contrast |
|---|---|---|
| `bg-canvas` | `#0A1416` | the page |
| `bg-sidebar` | `#0A1416` | the menu |
| `bg-surface` | `#101D20` | cards, tables, fields |
| `bg-elevated` | `#182A2E` | hover, code, table heads |
| `text-primary` | `#EAF2F1` | 15.16 surface · 13.10 elevated |
| `text-secondary` | `#93A8A9` | 6.90 surface · 5.97 elevated |
| `border-subtle` | `#1E3033` | dividers and card edges only (decorative) |
| `border-medium` | `#2C4448` | edge of secondary buttons (their label names them, so 3:1 is not needed) |
| `border-strong` | `#637E80` | fields, checkboxes: 3.96 surface · 3.42 elevated |
| `accent` | `#3FA7B0` | focus ring, chart bars, lower half of the mark: 6.04 surface · 5.23 elevated |
| `accent-tint` | `#12343A` | the open page in the menu, information |
| `chart-muted` | `#1F4F56` | bars beside the one under the pointer |
| `success-text` | `#86D28A` | 9.52 surface · 8.23 elevated · 7.77 on its tint |
| `success-tint` | `#17311C` |  |
| `warning-text` | `#F0B95B` | 9.68 surface · 8.37 elevated · 8.28 on its tint |
| `warning-tint` | `#33260F` | also the testnet band |
| `danger-text` | `#FF8A8F` | 7.62 surface · 6.59 elevated · 6.92 on its tint |
| `danger-tint` | `#3B191C` |  |
| `info-text` | `#74CFD8` | links and information: 9.57 surface · 8.27 elevated · 7.39 on `accent-tint` |
| `brand-panel` / `-text` / `-muted` | `#0B2C31` / `#F2F8F7` / `#A9C6C9` | the panel beside sign-in: 13.78 · 8.18 |
| `button-primary-bg / fg` | `#146F7A` / `#FFFFFF` | 5.86 |
| `button-success-bg / fg` | `#86D28A` / `#0A1416` | 10.31 |
| `button-danger-bg / fg` | `#FF8A8F` / `#0A1416` | 8.26 |

`focus-ring` equals `accent` in both themes (a separate token so it can change on its own).

### 3.3 In code

The values live in `packages/ui/src/tokens.ts` (source of truth) and `packages/ui/src/theme.css`
(CSS variables per `data-theme`, plus the Tailwind `@theme`). Tests keep the two identical and
check, in both themes, that every text token reaches 4.5:1 on **every** surface (canvas, sidebar,
surface, elevated), that `border-strong`, `accent` and `focus-ring` reach 3:1 on every surface,
and that status text on its tint and button labels on their fills reach 4.5:1.

Tailwind's default colour palette is removed, so only semantic utilities exist:

| Utility | Token |
|---|---|
| `bg-canvas` `bg-sidebar` `bg-surface` `bg-elevated` | backgrounds |
| `text-primary` `text-secondary` | text |
| `text-success` `text-warning` `text-danger` `text-info` | status text (also `fill-*`, `stroke-*` for icons) |
| `bg-success-tint` `bg-warning-tint` `bg-danger-tint` `bg-accent-tint` | badge, alert and selection backgrounds |
| `bg-button-primary` + `text-button-primary` (also `-success`, `-danger`) | buttons |
| `border-subtle` (decorative) · `border-medium` (secondary buttons) · `border-strong` (form controls) | borders |
| `bg-brand-panel` `text-brand-panel` `text-brand-panel-muted` | the brand panel |
| `ring-focus` · `outline-focus` · `accent` · `chart-muted` | focus, accents and charts |
| `text-display` `text-title` `text-section` `text-body` `text-label` `text-caption` `text-code` | type scale (§4), with line height and weight |
| `rounded-badge` `rounded-control` `rounded-card` `rounded-modal` `rounded-pill` | radius (§5) |
| `shadow-popover` `shadow-modal` · `ease-standard` | elevation (none in dark) and motion |

**Theme switching.** The preference (`light`, `dark`, `system`) is kept in `localStorage`
(`centrava-theme`) per browser and counts only in the dashboard (`THEME_CHOICE_PATHS`; the website and sign-in follow the system); storing it per user is not planned for the MVP. A tiny inline script in `<head>`
(`ThemeScript`) sets `data-theme` before the first paint, so there is no flash of the wrong theme;
it accepts a CSP nonce. `ThemeSwitcher` is a Light / Dark / System radio group, three icons with names (arrow keys work),
that follows the OS while on System and syncs across tabs.

Rule: **status is never conveyed by colour alone.** Every status has a label and an icon
(spec §15.6).

## 4. Typography

| Role | Font | Size / line-height | Weight |
|---|---|---|---|
| Display (marketing, empty states) | Geist | 28/36 | 600 |
| Page title | Geist | 22/30 | 600 |
| Section title | Geist | 16/24 | 600 |
| Body | Geist | 14/20 | 400 |
| Body strong | Geist | 14/20 | 500 |
| Label / caption | Geist | 12/16 – 13/18 | 500 |
| Code, hashes, addresses, IDs | Geist Mono | 13/20 | 400 |
| Amounts | Geist, `font-variant-numeric: tabular-nums` | inherit | 500 |

Fonts are self-hosted through `next/font/local` from the `@fontsource-variable/geist` and
`@fontsource-variable/geist-mono` npm packages (SIL Open Font License): one variable file per font
covers every weight, the browser makes no third-party requests, and builds need no network access.
Geist is preloaded; Geist Mono is not (it only appears in IDs, hashes and code).

Geist was chosen because its digits already have equal width, it draws clearly at 12–14 px and it has a
matching monospaced font. Large sizes are set tighter: display −0.03 em, page title −0.02 em, section −0.01 em.

## 5. Space, shape, elevation, icons

- Spacing scale (4 px base): `1=4, 2=8, 3=12, 4=16, 6=24, 8=32, 12=48`.
- Radius: badges `4`, inputs and buttons `6`, cards `8`, modals `10`, pills `999`. Small on purpose: a ledger is a precise thing.
- Width: a page is at most 80 rem wide, so that lines and tables stay readable on a large screen.
- Elevation: `0` flat (default); `1` cards on canvas (subtle 1 px border, no shadow); `2` popovers
  and menus; `3` modals. Shadows are soft and low-opacity. In dark theme, rely on surface
  lightness instead of shadows.
- Icons: Lucide, 16 px, `stroke-width: 1.75` in badges. An icon helps to find something again; it never replaces the word.
- Density: comfortable by default. Tables offer a "compact" toggle (row height 40 → 32).

## 6. Motion

Short and functional: 120–180 ms, ease-out, for hover, press, drawers and toasts. No decorative
animation on financial data. Respect `prefers-reduced-motion`. Numbers never "count up".

## 7. Financial display rules (spec §14.5)

| Element | Rule |
|---|---|
| Amounts | right-aligned in tables, tabular numerals, **full precision** in detail views (`125.0000000 USDC`). Lists may trim trailing zeros but never round significant digits; the tooltip shows the exact value. Always show the asset symbol next to the number. |
| Negative / debit | explicit `−` sign plus context ("Outflow"). Red is never the only signal. |
| Addresses & hashes | Geist Mono; middle-truncated in tables (`CDLZ…CYSC`) with copy button and full-value tooltip; full in detail views; link to an explorer with an external-link icon |
| Timestamps | relative in lists ("2 min ago") with absolute tooltip; detail views show local time **and** UTC (`15 Dec 2026, 15:51:05 IST · 10:21:05 UTC`) |
| Environment | Testnet: a persistent top band ("Testnet · test assets only · no real value") in warning tint, plus the environment pill in the switcher. Mainnet: neutral pill with a lock icon; any destructive dialog repeats "Mainnet". |
| Demo data | any sample or seeded data is labelled "Sample data" (spec §14.3) |

## 8. Status vocabulary (single source: `packages/ui/src/status.ts`)

Keys are the API's values. A test in `apps/web` fails if the API gains a status without a label
here, or loses one. Icons are Lucide 1.x names. `StatusBadge` renders icon + label, with the
explanation in a tooltip.

| Status | Label | Icon (Lucide) | Tone | Explanation (tooltip / docs) |
|---|---|---|---|---|
| deposit `credited` | Credited | `CircleCheck` | success | Funds arrived on-chain and were added to the customer's balance in the ledger. |
| deposit `unmatched` | Unmatched | `CircleQuestionMark` | warning | Funds arrived on-chain but could not be safely assigned to a customer. They are held in suspense for review. |
| deposit `failed` | Failed | `CircleX` | danger | Centrava could not process this event. Funds are not credited. See the exception. |
| reconciliation `reconciled` | Reconciled | `Scale` | success | Included in a reconciliation run where on-chain holdings matched the ledger. |
| reconciliation `unreconciled` | Not yet reconciled | `Clock` | neutral | Not covered by a completed reconciliation run yet. |
| reconciliation `discrepancy` | Discrepancy | `TriangleExclamationPoint` | danger | A reconciliation run covering this record found a mismatch. |
| reconciliation run `running` / `matched` / `discrepancy` | In progress / Matched / Discrepancy | `Hourglass` / `Scale` / `TriangleExclamationPoint` | info / success / danger | being compared · every balance is equal, to the last unit · something differs, see its exception |
| reconciliation run `incomplete` / `failed` | Not compared / Failed | `Timer` / `CircleX` | warning / danger | nothing was compared: neither a match nor a discrepancy |
| severity `info` / `warning` / `critical` | Info / Warning / Critical | `CircleDot` / `TriangleExclamationPoint` / `OctagonExclamationPoint` | neutral / warning / danger | good to know · needs attention, the ledger is correct · records may be missing or wrong |
| exception `open` / `investigating` / `resolved` / `dismissed` | Open / Investigating / Resolved / Dismissed | `CircleDot` / `Search` / `Check` / `CircleMinus` | warning / info / success / neutral | Needs someone · someone is looking · fixed · closed without action (closing is final) |
| webhook delivery `pending` | Queued | `Hourglass` | neutral | Waiting to be sent (new, or retried by hand). |
| webhook delivery `succeeded` | Delivered | `Check` | success | The endpoint answered 2xx. |
| webhook delivery `failed_retrying` | Retrying | `RefreshCw` | warning | Retried automatically for about 27 hours. |
| webhook delivery `failed` | Failed | `CircleX` | danger | Refused by the receiver (4xx other than 408/429, or a redirect), or a manual retry failed. |
| webhook delivery `dead` | Failed permanently | `OctagonX` | danger | Failed 8 times over about 27 hours. |
| webhook endpoint `enabled` / `disabled` / `auto_disabled` / `archived` | Enabled / Paused / Stopped / Deleted | `CircleCheck` / `CirclePause` / `OctagonExclamationPoint` / `CircleMinus` | success / neutral / danger / neutral | receives events · paused by the team · stopped by Centrava (410, or 5 days of failures) · final, log kept |
| API key `active` / `revoked` / `expired` | Active / Revoked / Expired | `CircleCheck` / `CircleX` / `Timer` | success / neutral / neutral | works · stopped by the team · reached its expiry date |
| destination `active` / `allocation_paused` / `archived` | Active / Paused / Archived | `CircleCheck` / `CirclePause` / `CircleMinus` | success / warning / neutral | new addresses allowed · none, existing ones work · final; payments still recorded |
| indexer `ok` / `behind` / `halted` | Healthy / Delayed / Stopped | `Activity` / `Timer` / `OctagonExclamationPoint` | success / warning / danger | real time · late but nothing lost · stopped for safety, an operator must act |
| indexer `paused` / `idle` / `unknown` | Paused / Idle / Unknown | `CirclePause` / `CircleMinus` / `CircleQuestionMark` | neutral / neutral / warning | paused by an operator · no destination watched yet · position could not be read |

## 9. Component inventory

Built on shadcn/ui primitives (Radix-based, accessible), restyled with our tokens. Primitives live
in `packages/ui/src/primitives/` (Button, Badge, Card, Input, Label, Dialog, AlertDialog, Tooltip,
Tabs, Skeleton, Alert, CopyButton), domain components in `packages/ui/src/domain/`; all are
exported from `@centrava/ui/react`. Run `pnpm --filter @centrava/web dev` and open
`/dev/ui` to see every component in both themes (development only: production builds answer 404
and do not bundle the gallery).

**Implemented in P7-T02:** `StatusBadge`, `AmountDisplay`, `AssetBadge`, `AddressDisplay`,
`HashDisplay`, `SecretReveal`, `CodeSnippet`, `ConfirmActionDialog`, `EmptyState`, `ErrorState`,
`StaleDataNotice`, `PermissionGate`.

**Implemented in P7-T03** (`apps/web/components/shell/`): `AppShell`, sidebar, top bar,
`OrgSwitcher`, `EnvironmentSwitcher`, `EnvironmentBanner`, `CommandMenu`, indexer health; and the
primitives `DropdownMenu`, `Command`, `Sheet`. Not yet: collapsing the sidebar on desktop, and
confirming a switch that would discard form input.

**Implemented in P7-T05:** `Select` (the browser's own, so keyboard and mobile support come for
free), `DataTable`, `EventTimeline`, `TimeDisplay` (relative in lists; local time and
UTC in detail views) and `QrCode` (always dark on white, because many scanners cannot read inverted
codes). The filter bar, evidence panel and ledger postings are in
`apps/web/components/operations/`.

**Implemented in P7-T06** (`apps/web/components/developers/`): the endpoint form, delivery log and
`SecretDialog` (a form whose answer is a secret shown once). `DialogContent` takes `closable={false}`
for that, and scrolls when it is taller than the screen. The others arrive with the pages that need them.

Decisions worth knowing:
- `AmountDisplay` formats with integer string arithmetic (via `@centrava/core`), groups thousands,
  uses a real minus sign (−), and becomes focusable only when a list view trimmed digits, so the
  exact value is reachable by keyboard without adding a tab stop to every amount.
- `AddressDisplay` / `HashDisplay` show the short form to sighted users and the full value to
  screen readers; explorer links come from the API (`explorer_url`), never built in the UI.
- `PermissionGate` disables with `aria-disabled` (not `disabled`), so the action stays focusable and
  its reason is announced and shown in a tooltip.
- `SecretReveal` never puts the secret in an attribute, warns before leaving the page unconfirmed,
  and removes the secret from the page after "Done".

| Component | Purpose | Key requirements |
|---|---|---|
| `AppShell`, `AppSidebar`, `TopBar` | layout | collapsible sidebar, skip-to-content link, landmarks |
| `OrgSwitcher`, `EnvironmentSwitcher`, `EnvironmentBanner` | context | environment always visible; switching confirms if it would discard form input |
| `CommandMenu` (⌘K) | navigation and search by ID or hash | paste a `dep_…`, tx hash, `W…` or `C…` to jump directly |
| `Logo`, `LogoMark` | the brand | `packages/ui/src/brand/`, also as `@centrava/ui/brand`; colours follow the theme; see [brand.md](brand.md) §3 |
| `DepositChart` | credited amounts over time (`operations/deposit-chart.tsx`) | §10 |
| `AuthFrame` | pages outside an organization | the form, and beside it what the product does (from 1024 px) |
| `DataTable` | all lists | a real `<table>`; the API filters, orders and pages (newest first), so there is no table library; lesser columns hide on narrow screens. Not yet: sorting, choosing columns, sticky header |
| `FilterBar` | filtering | one compact row; rare filters under "More filters"; on a phone all of them open with a button; reflected in the URL (shareable) |
| `StatusBadge` | statuses | from §8 only |
| `AmountDisplay` | money | raw + decimals → exact string; asset symbol; tooltip with raw units |
| `AssetBadge` | asset identity | symbol, issuer domain if known, "unverified" warning for non-derived contracts |
| `AddressDisplay`, `HashDisplay` | chain identifiers | truncation, copy, explorer link, type label (W/M/C/G) |
| `EventTimeline` | deposit lifecycle | each step with timestamp and evidence link |
| `EvidencePanel` | raw chain evidence | decoded fields + raw XDR (collapsible) + decoder version |
| `LedgerEntryTable` | postings | debit/credit columns, balanced check indicator |
| `ReconciliationCard` | a balance that does not match (`Difference` in `operations/reconciliation.tsx`) | on-chain vs ledger vs diff, components |
| `ExceptionCard` | exception summary (a row of the queue, and the page in `operations/exceptions.tsx`) | severity, age, subject link, actions by permission |
| `SecretReveal` | API key / webhook secret | shown once, copy, "I have stored it" confirmation, cannot reopen |
| `CodeSnippet` | code samples | language tabs (cURL, Node, SDK); key placeholders; copy |
| `WebhookEndpointForm`, `DeliveryLog` | webhooks | event-type picker, test send, attempt timeline |
| `ConfirmActionDialog` | sensitive actions | type-to-confirm for destructive actions; `recover` offers a fix in place (signing in again), then retries; no environment badge for organization-wide actions |
| `EmptyState`, `ErrorState`, `StaleDataNotice` | states | every data view has all of them (spec §14.5) |
| `PermissionGate` | UI visibility | hides or disables actions without permission (server still enforces) |

**Implemented in P7-T07** (`apps/web/components/settings/` and `components/auth/sensitive-action.tsx`):
`FormDialog` (a form for a sensitive action: asks to sign in again when needed, and keeps what was
typed) and the two-factor set-up with its once-only backup codes.

**Implemented in P8-T05** (`apps/web/components/operations/`): the reconciliation and exceptions pages,
`Actor` (who did something: a member's name, an API key's ID, or Centrava), and the primitive `Textarea`.

## 10. Data visualisation

- We draw charts ourselves with plain elements: one bar chart does not justify a chart library. Look at
  Recharts again when a chart needs more than bars.
- One asset per chart, never two scales. Bars are `accent`; under the pointer one stays, the others turn
  `chart-muted`. Text is never in a chart colour.
- Bars are at most 24 px wide, start at zero and have 2 px of space between them. Axis values are round
  numbers (1, 2 or 5 and zeros).
- A bar covers a whole UTC hour or day; the last one is still running. The total above the chart covers exactly
  the same time, so the two always agree.
- Money stays in integers. Only a bar's height is a rounded number.
- Every chart has "Show as table" with the same amounts.
- A second series needs colours tested for colour blindness first. Never encode a status by colour alone.

## 11. Accessibility checklist (per component and page)

The browser tests check much of this by themselves: a new page goes into `expectPagesAccessible`
(`apps/web/e2e/support/accessibility.ts`), a new dialog or menu into `expectAccessible`. They run axe
in both themes and check the page's width. `tabTo` checks the focus ring at every Tab stop. Axe finds
only part of what can be wrong, so the list still applies.

- [ ] Keyboard reachable and operable; visible focus ring (`accent`, 2 px, 2 px offset).
- [ ] Contrast per §3; verified in both themes (automated with axe in Playwright).
- [ ] Links inside text are underlined, never marked by colour alone. In a table column of links, the underline appears on hover.
- [ ] Labels for all inputs; errors announced (`aria-live="polite"`); `aria-describedby` for help text.
- [ ] Tables use proper `<th scope>`; sortable headers announce their state.
- [ ] Dialogs trap focus and restore it on close, also when code opens them (the shared dialogs do this); `Esc` closes non-destructive dialogs.
- [ ] Target size ≥ 24×24 px (WCAG 2.2 2.5.8).
- [ ] Works at 200 % zoom and 1024 px width; no sideways scrolling of the page down to 320 px.
