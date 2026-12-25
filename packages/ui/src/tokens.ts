/**
 * Design tokens: the single source of truth for colour values (docs/design/design-system.md §1–§3).
 *
 * Three layers: brand primitives → semantic tokens per theme → (rare) component tokens. Components
 * use semantic tokens only, through the Tailwind utilities defined in `theme.css`
 * (`bg-surface`, `text-secondary`, `border-strong`, …), never raw hex values.
 *
 * `theme.css` declares the same values as CSS custom properties; a unit test keeps the two in
 * step, and another checks every text/background pair against WCAG 2.2 AA.
 */

/** Brand palette (design-system §2). Not exposed as utilities: use the semantic tokens. */
export const brandPalette = {
  petrol: "#0B5A63",
  petrolBright: "#3FA7B0",
  ink: "#0E2225",
  mist: "#EAF2F1",
} as const;

export const THEME_NAMES = ["light", "dark"] as const;
export type ThemeName = (typeof THEME_NAMES)[number];

/** Semantic colour tokens. Keys are CSS custom property names without the leading `--`. */
export type ColorToken =
  | "bg-canvas"
  | "bg-sidebar"
  | "bg-surface"
  | "bg-elevated"
  | "text-primary"
  | "text-secondary"
  | "border-subtle"
  | "border-medium"
  | "border-strong"
  | "accent"
  | "accent-tint"
  | "chart-muted"
  | "focus-ring"
  | "success-text"
  | "success-tint"
  | "warning-text"
  | "warning-tint"
  | "danger-text"
  | "danger-tint"
  | "info-text"
  | "brand-panel"
  | "brand-panel-text"
  | "brand-panel-muted"
  | "button-primary-bg"
  | "button-primary-fg"
  | "button-success-bg"
  | "button-success-fg"
  | "button-danger-bg"
  | "button-danger-fg";

/** Hex colour values per theme (design-system §3, contrast-corrected for WCAG AA). */
export const colorTokens: Record<ThemeName, Record<ColorToken, string>> = {
  light: {
    "bg-canvas": "#F5F7F6",
    "bg-sidebar": "#FFFFFF",
    "bg-surface": "#FFFFFF",
    "bg-elevated": "#ECF0EF",
    "text-primary": "#0E2225",
    "text-secondary": "#56686A",
    "border-subtle": "#DFE6E5",
    "border-medium": "#CBD6D5",
    "border-strong": "#748788",
    accent: "#0B5A63",
    "accent-tint": "#E0EFF0",
    "chart-muted": "#B5D6D9",
    "focus-ring": "#0B5A63",
    "success-text": "#25733A",
    "success-tint": "#E6F3E6",
    "warning-text": "#855300",
    "warning-tint": "#FCF1DC",
    "danger-text": "#B4232F",
    "danger-tint": "#FCEAEA",
    "info-text": "#0B5A63",
    "brand-panel": "#083A40",
    "brand-panel-text": "#F2F8F7",
    "brand-panel-muted": "#A9C6C9",
    "button-primary-bg": "#0B5A63",
    "button-primary-fg": "#FFFFFF",
    "button-success-bg": "#25733A",
    "button-success-fg": "#FFFFFF",
    "button-danger-bg": "#B4232F",
    "button-danger-fg": "#FFFFFF",
  },
  dark: {
    "bg-canvas": "#0A1416",
    "bg-sidebar": "#0A1416",
    "bg-surface": "#101D20",
    "bg-elevated": "#182A2E",
    "text-primary": "#EAF2F1",
    "text-secondary": "#93A8A9",
    "border-subtle": "#1E3033",
    "border-medium": "#2C4448",
    "border-strong": "#637E80",
    accent: "#3FA7B0",
    "accent-tint": "#12343A",
    "chart-muted": "#1F4F56",
    "focus-ring": "#3FA7B0",
    "success-text": "#86D28A",
    "success-tint": "#17311C",
    "warning-text": "#F0B95B",
    "warning-tint": "#33260F",
    "danger-text": "#FF8A8F",
    "danger-tint": "#3B191C",
    "info-text": "#74CFD8",
    "brand-panel": "#0B2C31",
    "brand-panel-text": "#F2F8F7",
    "brand-panel-muted": "#A9C6C9",
    "button-primary-bg": "#146F7A",
    "button-primary-fg": "#FFFFFF",
    "button-success-bg": "#86D28A",
    "button-success-fg": "#0A1416",
    "button-danger-bg": "#FF8A8F",
    "button-danger-fg": "#0A1416",
  },
};

/** Backgrounds that text and controls sit on directly. */
export const SURFACE_TOKENS = ["bg-canvas", "bg-sidebar", "bg-surface", "bg-elevated"] as const;

/** Text tokens: each must reach 4.5:1 on every surface (WCAG 1.4.3). */
export const TEXT_TOKENS = [
  "text-primary",
  "text-secondary",
  "success-text",
  "warning-text",
  "danger-text",
  "info-text",
] as const;

/** Non-text UI tokens (form-control borders, accents, focus ring): 3:1 on every surface (WCAG 1.4.11). */
export const UI_TOKENS = ["border-strong", "accent", "focus-ring"] as const;

/** Status text on its own tinted badge background: 4.5:1. */
export const STATUS_TINT_PAIRS = [
  ["success-text", "success-tint"],
  ["warning-text", "warning-tint"],
  ["danger-text", "danger-tint"],
  ["info-text", "accent-tint"],
  ["brand-panel-text", "brand-panel"],
  ["brand-panel-muted", "brand-panel"],
] as const satisfies ReadonlyArray<readonly [ColorToken, ColorToken]>;

/** Tinted backgrounds that alerts and badges use; body text sits on them too. */
export const TINT_TOKENS = ["success-tint", "warning-tint", "danger-tint", "accent-tint"] as const;

/** Body text that appears on tinted alerts (alert titles and descriptions): 4.5:1. */
export const TEXT_ON_TINT_TOKENS = ["text-primary", "text-secondary"] as const;

/** Button label on button fill: 4.5:1. */
export const BUTTON_PAIRS = [
  ["button-primary-fg", "button-primary-bg"],
  ["button-success-fg", "button-success-bg"],
  ["button-danger-fg", "button-danger-bg"],
] as const satisfies ReadonlyArray<readonly [ColorToken, ColorToken]>;
