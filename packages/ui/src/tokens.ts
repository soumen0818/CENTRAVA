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
  navy: "#172C49",
  emerald: "#16A078",
  slate: "#64748B",
  amber: "#E5A33D",
  danger: "#D94B55",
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
  | "border-strong"
  | "accent"
  | "focus-ring"
  | "success-text"
  | "success-tint"
  | "warning-text"
  | "warning-tint"
  | "danger-text"
  | "danger-tint"
  | "info-text"
  | "button-primary-bg"
  | "button-primary-fg"
  | "button-success-bg"
  | "button-success-fg"
  | "button-danger-bg"
  | "button-danger-fg";

/** Hex colour values per theme (design-system §3, contrast-corrected for WCAG AA). */
export const colorTokens: Record<ThemeName, Record<ColorToken, string>> = {
  light: {
    "bg-canvas": "#F7F9FC",
    "bg-sidebar": "#FFFFFF",
    "bg-surface": "#FFFFFF",
    "bg-elevated": "#F1F5F9",
    "text-primary": "#172C49",
    "text-secondary": "#5B6B80",
    "border-subtle": "#E2E8F0",
    "border-strong": "#7C8BA1",
    accent: "#16A078",
    "focus-ring": "#16A078",
    "success-text": "#0E7A5B",
    "success-tint": "#E7F6F1",
    "warning-text": "#9A6206",
    "warning-tint": "#FDF3E3",
    "danger-text": "#B42D38",
    "danger-tint": "#FCEBEC",
    "info-text": "#2563EB",
    "button-primary-bg": "#172C49",
    "button-primary-fg": "#FFFFFF",
    "button-success-bg": "#0E7A5B",
    "button-success-fg": "#FFFFFF",
    "button-danger-bg": "#B42D38",
    "button-danger-fg": "#FFFFFF",
  },
  dark: {
    "bg-canvas": "#0B1220",
    "bg-sidebar": "#111B2B",
    "bg-surface": "#172438",
    "bg-elevated": "#1D2B40",
    "text-primary": "#F1F5F9",
    "text-secondary": "#9CAFC4",
    "border-subtle": "#29384D",
    "border-strong": "#62769A",
    accent: "#3CC69B",
    "focus-ring": "#3CC69B",
    "success-text": "#3CC69B",
    "success-tint": "#12382F",
    "warning-text": "#F0B85A",
    "warning-tint": "#3A2E17",
    "danger-text": "#F07178",
    "danger-tint": "#3D1E24",
    "info-text": "#60A5FA",
    "button-primary-bg": "#F1F5F9",
    "button-primary-fg": "#0B1220",
    "button-success-bg": "#3CC69B",
    "button-success-fg": "#0B1220",
    "button-danger-bg": "#F07178",
    "button-danger-fg": "#0B1220",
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
] as const satisfies ReadonlyArray<readonly [ColorToken, ColorToken]>;

/** Tinted backgrounds that alerts and badges use; body text sits on them too. */
export const TINT_TOKENS = ["success-tint", "warning-tint", "danger-tint"] as const;

/** Body text that appears on tinted alerts (alert titles and descriptions): 4.5:1. */
export const TEXT_ON_TINT_TOKENS = ["text-primary", "text-secondary"] as const;

/** Button label on button fill: 4.5:1. */
export const BUTTON_PAIRS = [
  ["button-primary-fg", "button-primary-bg"],
  ["button-success-fg", "button-success-bg"],
  ["button-danger-fg", "button-danger-bg"],
] as const satisfies ReadonlyArray<readonly [ColorToken, ColorToken]>;
