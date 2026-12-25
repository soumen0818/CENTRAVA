# Brand

> **Status:** Logo, colours and font in use since 2026-12-25. **Not legally cleared** (§5): neither the name nor
> the mark has been searched or registered.

## 1. Name and usage

- **Name:** Centrava. Always capitalised as one word. Never "CentraVa", "CENTRAVA" in prose, or
  "Centrava's platform" where "Centrava" alone works.
- **Previous working name:** MuxPay. Superseded; never use it in code, packages, UI or docs
  except in historical notes.
- **Tagline:** "The infrastructure behind every transaction."
- **Descriptor:** "Deposit intelligence and reconciliation, starting with Stellar."
- **Package and code namespace:** `@centrava/*` on npm *(check availability in Phase 1)*;
  GitHub org `centrava` *(check)*; crate prefix `centrava-`.

## 2. Voice

Calm, precise and dependable, like a good accountant who also writes clean code.

| Do | Don't |
|---|---|
| "Credited to customer balance" | "Payment successful! 🎉" |
| "Unmatched: routing ID not found on this destination" | "Oops, something went wrong" |
| "Not yet independently audited" | "Bank-grade security" |
| "Starting with Stellar" | "The first and only…" |

## 3. Logo

**The idea.** A C made of two halves that meet but do not touch: the payment on the chain and the entry in the
ledger. Centrava's work is that the two agree. Every end is cut at the same 30° angle, which gives the mark its
direction; the open side stands for what connects to it.

| Part | On light | On dark |
|---|---|---|
| Upper half, and the name | Ink `#0E2225` | Mist `#EAF2F1` |
| Lower half | Petrol `#0B5A63` | Petrol bright `#3FA7B0` |
| App icon | Petrol tile, white and `#9BD3D8` | the same |

The name is set in Geist SemiBold, slightly tightened (−0.04 em).

**Rules**

- Keep free space around it of at least a quarter of the mark's height. The files already include some.
- Smallest size: 16 px for the mark, 72 px wide for the mark with the name.
- One colour only (print, engraving, a busy background): use the black or white files, never a grey one.
- Do not recolour, outline, tilt, stretch or animate it, close the gap, add a shadow or a gradient, or put it on a
  photograph. Do not type the name in another font beside the mark.

**Files.** The shape has one source, `packages/ui/src/brand/geometry.ts`. A test checks that every exported file has
the same shape.

| Use | File |
|---|---|
| In React | `Logo`, `LogoMark` from `@centrava/ui/react` or `@centrava/ui/brand`; colours follow the theme |
| Mark | `apps/web/public/brand/centrava-symbol-{color,color-on-dark,black,white}.svg` |
| Mark and name, side by side | `centrava-logo-….svg` |
| Mark above name | `centrava-stacked-….svg` |
| For tools without SVG | `centrava-symbol-color@4x.png`, `centrava-logo-color@4x.png`, and `-on-dark` |
| App icon | `centrava-app-icon.svg`, `-192.png`, `-512.png` (square, for masked icons) |
| Browser tab, phone home screen | `icon.svg`, `favicon.ico`, `apple-icon.png` in `apps/web/app` and `apps/docs/app` |

## 4. Colour and type

Petrol, ink and mist, with Geist for text and Geist Mono for IDs, hashes and code. The full palette for both
themes, with its contrast, is in [design-system.md](design-system.md) §2–§4.

## 5. Trademark and domain checklist (before public launch, spec §2.4)

| Check | Where | Done | Date | Result |
|---|---|---|---|---|
| Exact + phonetic + visually similar names, classes 9 / 36 / 42 | India TM public search | ☐ | | |
| Same | WIPO Global Brand Database | ☐ | | |
| Same | USPTO Trademark Search | ☐ | | |
| Same | EUIPO | ☐ | | |
| `centrava.com`, `centrava.io` | registrar WHOIS | ☐ | | |
| npm `@centrava`, GitHub `centrava`, X / LinkedIn handles | respective sites | ☐ | | |
| The mark: visually similar logos, classes 9 / 36 / 42 | the registers above, image search | ☐ | | |
| Counsel review of class 36 descriptions | qualified counsel | ☐ | | |

Record every search with date and outcome. **Do not claim clearance until verified.**
