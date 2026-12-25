import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";

// Adapted from shadcn/ui (MIT), restyled with Centrava tokens.
export const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-control text-label font-medium transition-colors duration-150 ease-standard disabled:pointer-events-none disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-button-primary text-button-primary hover:brightness-110 active:brightness-95",
        success: "bg-button-success text-button-success hover:brightness-110 active:brightness-95",
        danger: "bg-button-danger text-button-danger hover:brightness-110 active:brightness-95",
        secondary: "border border-medium bg-surface text-primary hover:border-strong hover:bg-elevated",
        ghost: "text-secondary hover:bg-elevated hover:text-primary",
        link: "text-info underline-offset-4 hover:underline",
      },
      size: {
        sm: "h-8 px-2.5",
        md: "h-9 px-3.5",
        // 32 px square: above the 24 px minimum target size (WCAG 2.5.8).
        icon: "size-8 [&_svg]:size-4",
      },
    },
    // A link in the text: no box around it, whatever the size.
    compoundVariants: [{ variant: "link", class: "h-auto px-0" }],
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export interface ButtonProps extends ComponentProps<"button">, VariantProps<typeof buttonVariants> {
  /** Render the child element (for example a link) with button styles. */
  readonly asChild?: boolean;
}

export function Button({ className, variant, size, asChild = false, type, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      // Plain buttons never submit a surrounding form by accident.
      {...(asChild ? {} : { type: type ?? "button" })}
      {...props}
    />
  );
}
