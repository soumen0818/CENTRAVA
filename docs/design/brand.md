# Brand

> **Status:** Working brand direction (spec §2). **Not legally cleared.**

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

## 3. Logo brief (spec §2.3)

- Minimal geometric **C** built from connected segments (routing, infrastructure), with an open
  side (connectivity, extensibility).
- No coins, chain links or generic blockchain motifs. No glow, no heavy 3D.
- Must work at 16 px (favicon) and in single-colour.
- Deliverables, as SVG source (vector, hand-validated, not a traced raster):
  1. Primary colour symbol (Navy + Emerald)
  2. Monochrome dark
  3. Monochrome light
  4. Transparent exports (SVG, PNG @1x/2x/3x)
  5. Favicon set (`favicon.svg`, `favicon.ico`, `apple-touch-icon.png`, maskable PWA icon)
  6. Symbol + wordmark lockup (horizontal and stacked)
- Location: `apps/web/public/brand/` and `packages/ui/src/brand/` (React component with
  `variant` prop).
- Until the final mark exists, use a simple typographic placeholder. Never ship the generated
  raster concept as a production asset.

## 4. Trademark and domain checklist (before public launch, spec §2.4)

| Check | Where | Done | Date | Result |
|---|---|---|---|---|
| Exact + phonetic + visually similar names, classes 9 / 36 / 42 | India TM public search | ☐ | | |
| Same | WIPO Global Brand Database | ☐ | | |
| Same | USPTO Trademark Search | ☐ | | |
| Same | EUIPO | ☐ | | |
| `centrava.com`, `centrava.io` | registrar WHOIS | ☐ | | |
| npm `@centrava`, GitHub `centrava`, X / LinkedIn handles | respective sites | ☐ | | |
| Counsel review of class 36 descriptions | qualified counsel | ☐ | | |

Record every search with date and outcome. **Do not claim clearance until verified.**
