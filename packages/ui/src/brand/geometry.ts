/**
 * The Centrava mark (docs/design/brand.md §3): a C in two halves that meet without touching. The
 * upper half is the payment on the chain, the lower half the entry in the ledger. Every end is cut
 * at the same 30° angle. Drawn on a 64 × 64 grid with 8 units of clear space.
 *
 * This file is the source: a test checks that the exported SVG files use the same paths.
 */
export const MARK_VIEW_BOX = "0 0 64 64";
export const MARK_UPPER = "M9.14 39.31A24 24 0 0 1 32 8H56L47.92 22H32A10 10 0 0 0 22 31.88Z";
export const MARK_LOWER = "M10.78 43.21A24 24 0 0 0 32 56H56L47.92 42H32A10 10 0 0 1 22.92 36.2Z";
