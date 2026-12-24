import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * tailwind-merge taught our theme (theme.css): without this it would read `text-title` (a font
 * size) as a text colour and drop it next to `text-primary`.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["display", "title", "section", "body", "label", "caption", "code"],
      radius: ["badge", "control", "card", "modal", "pill"],
      shadow: ["popover", "modal"],
      ease: ["standard"],
    },
  },
});

/** Joins class names; later Tailwind classes override earlier conflicting ones. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
