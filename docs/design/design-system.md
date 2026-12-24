# Design System

> **Status:** Tokens, theme switching and fonts implemented (P7-T01); components in P7-T02 ·
> **Implementation:** `packages/ui` (shared shadcn/ui-based components) + Tailwind CSS v4 `@theme` tokens · **Accessibility target:** WCAG 2.2 AA
> **Direction (spec §15.1):** premium fintech, restrained and modern. Quality cues from Stripe,
> Linear, Ramp and Vercel, **without copying** their designs.

## 1. Token architecture

Three layers. Components use only **semantic** tokens, never raw hex values (spec §15.7).

```
primitive  (brand palette, raw values)  →  semantic (role-based, per theme)  →  component (rare overrides)
--navy-900: #172C49                         --color-text-primary                 --button-primary-bg
```

Tokens are defined as CSS custom properties, switched by `data-theme="light|dark"` on `<html>`,
and exposed to Tailwind v4 through `@theme inline`. The theme preference (`light`, `dark` or
`system`) is stored per user and applied before first paint to avoid a flash.

## 2. Brand palette (primitives, from spec §15.2)

| Primitive | Value | Use |
|---|---|---|
| Navy | `#172C49` | brand, primary text (light), primary button (light) |
| Emerald | `#16A078` | brand accent, positive **fills/icons/charts**, focus ring (light) |
| Slate | `#64748B` | brand neutral |
| Amber | `#E5A33D` | warning **fills/icons** |
| Danger | `#D94B55` | error **fills/icons** |

## 3. Semantic tokens: corrected for WCAG AA

Contrast ratios were computed 2026-12-15. "Text" tokens are ≥ 4.5:1 on the surfaces they sit on.
"Border-strong" (form controls) is ≥ 3:1 (WCAG 1.4.11).

### 3.1 Light theme

| Token | Value | Notes / contrast |
|---|---|---|
| `bg-canvas` | `#F7F9FC` | spec |
| `bg-sidebar` | `#FFFFFF` | spec |
| `bg-surface` | `#FFFFFF` | spec |
| `bg-elevated` | `#F1F5F9` | spec |
| `text-primary` | `#172C49` | 14.07 on surface |
| `text-secondary` | **`#5B6B80`** | 5.44 surface · 4.97 elevated (spec's `#64748B` fails on elevated: 4.34) |
| `border-subtle` | `#E2E8F0` | dividers and card edges only (decorative) |
| `border-strong` | **`#7C8BA1`** | inputs, checkboxes: 3.46 on surface |
| `accent` | `#16A078` | non-text accents, focus ring (3.32 ≥ 3:1) |
| `success-text` | **`#0E7A5B`** | 5.31 surface · 4.77 on success tint |
| `success-tint` | `#E7F6F1` | badge background |
| `warning-text` | **`#9A6206`** | 5.09 surface · 4.63 on warning tint |
| `warning-tint` | `#FDF3E3` | |
| `danger-text` | **`#B42D38`** | 6.23 surface · 5.41 on danger tint |
| `danger-tint` | `#FCEBEC` | |
| `info-text` | `#2563EB` | 5.17 surface |
| `button-primary-bg / fg` | `#172C49` / `#FFFFFF` | 14.07 |
| `button-success-bg / fg` | `#0E7A5B` / `#FFFFFF` | 5.31 (white on spec Emerald is only 3.32 ❌) |
| `button-danger-bg / fg` | `#B42D38` / `#FFFFFF` | 6.23 |

### 3.2 Dark theme

| Token | Value | Notes / contrast |
|---|---|---|
| `bg-canvas` | `#0B1220` | spec |
| `bg-sidebar` | `#111B2B` | spec |
| `bg-surface` | `#172438` | spec |
| `bg-elevated` | `#1D2B40` | spec |
| `text-primary` | `#F1F5F9` | 14.24 surface |
| `text-secondary` | `#9CAFC4` | 6.94 surface · 6.35 elevated |
| `border-subtle` | `#29384D` | decorative |
| `border-strong` | **`#62769A`** | 3.40 surface · 3.11 elevated |
| `accent` | **`#3CC69B`** | 7.24 surface |
| `success-text` | **`#3CC69B`** | 6.62 elevated · 5.97 on tint |
| `success-tint` | `#12382F` | |
| `warning-text` | **`#F0B85A`** | 7.96 elevated · 7.40 on tint |
| `warning-tint` | `#3A2E17` | |
| `danger-text` | **`#F07178`** | 4.99 elevated · 5.21 on tint (spec `#D94B55` is 3.78 ❌) |
| `danger-tint` | `#3D1E24` | |
| `info-text` | `#60A5FA` | 6.14 surface |
| `button-primary-bg / fg` | `#F1F5F9` / `#0B1220` | high contrast, calm |
| `button-success-bg / fg` | `#3CC69B` / `#0B1220` | 8.69 |
| `button-danger-bg / fg` | `#F07178` / `#0B1220` | 6.54 |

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
| `bg-success-tint` `bg-warning-tint` `bg-danger-tint` | badge backgrounds |
| `bg-button-primary` + `text-button-primary` (also `-success`, `-danger`) | buttons |
| `border-subtle` (decorative) · `border-strong` (form controls) | borders |
| `ring-focus` · `outline-focus` · `accent` | focus and accents |
| `text-display` `text-title` `text-section` `text-body` `text-label` `text-caption` `text-code` | type scale (§4), with line height and weight |
| `rounded-badge` `rounded-control` `rounded-card` `rounded-modal` `rounded-pill` | radius (§5) |
| `shadow-popover` `shadow-modal` · `ease-standard` | elevation (none in dark) and motion |

**Theme switching.** The preference (`light`, `dark`, `system`) is kept in `localStorage`
(`centrava-theme`) per browser; storing it per user is not planned for the MVP. A tiny inline script in `<head>`
(`ThemeScript`) sets `data-theme` before the first paint, so there is no flash of the wrong theme;
it accepts a CSP nonce. `ThemeSwitcher` is a Light / Dark / System radio group (arrow keys work)
that follows the OS while on System and syncs across tabs.

Rule: **status is never conveyed by colour alone.** Every status has a label and an icon
(spec §15.6).

## 4. Typography (spec §15.5)

| Role | Font | Size / line-height | Weight |
|---|---|---|---|
| Display (marketing, empty states) | Inter | 28/36 | 600 |
| Page title | Inter | 22/30 | 600 |
| Section title | Inter | 16/24 | 600 |
| Body | Inter | 14/20 | 400 |
| Body strong | Inter | 14/20 | 500 |
| Label / caption | Inter | 12/16 – 13/18 | 500 |
| Code, hashes, addresses, IDs | Geist Mono | 13/20 | 400 |
| Amounts | Inter, `font-variant-numeric: tabular-nums` | inherit | 500 |

Fonts are self-hosted through `next/font/local` from the `@fontsource-variable/inter` and
`@fontsource-variable/geist-mono` npm packages (SIL Open Font License): one variable file per font
covers every weight, the browser makes no third-party requests, and builds need no network access.
Inter is preloaded; Geist Mono is not (it only appears in IDs, hashes and code).

## 5. Space, shape, elevation, icons

- Spacing scale (4 px base): `1=4, 2=8, 3=12, 4=16, 6=24, 8=32, 12=48`.
- Radius: inputs and buttons `8`, cards `12`, modals and sheets `14`, badges `6`, pills `999`.
- Elevation: `0` flat (default); `1` cards on canvas (subtle 1 px border, no shadow); `2` popovers
  and menus; `3` modals. Shadows are soft and low-opacity. In dark theme, rely on surface
  lightness instead of shadows.
- Icons: Lucide, 16 (inline), 18 (buttons), 20 (navigation), `stroke-width: 1.75`.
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
free), `DataTable`, `StatCard`, `EventTimeline`, `TimeDisplay` (relative in lists; local time and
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
| `StatCard` | KPI tiles | value, label, delta vs previous period, "as of ledger N", loading skeleton |
| `DataTable` | all lists | a real `<table>`; the API filters, orders and pages (newest first), so there is no table library; lesser columns hide on narrow screens. Not yet: sorting, choosing columns, sticky header |
| `FilterBar`, `DateRangePicker` | filtering | filters reflected in the URL (shareable) |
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

- Recharts, themed by tokens (not installed yet: the first pages need numbers, not charts). Charts are secondary to tables: deposits over time, by asset, and
  unmatched rate.
- Categorical palette starts with Navy, Emerald, a muted blue and a muted violet, validated in
  both themes. Never encode status *only* by chart colour.
- Every chart has a text alternative (summary sentence or data table toggle).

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
