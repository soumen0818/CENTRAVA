import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../lib/cn.js";

export const alertVariants = cva(
  "grid items-start gap-x-3 has-[>svg]:grid-cols-[auto_1fr] gap-y-1 rounded-card border px-4 py-3 text-body [&>svg]:mt-0.5 [&>svg]:size-4",
  {
    variants: {
      tone: {
        info: "border-transparent bg-accent-tint text-primary [&>svg]:text-info",
        warning: "border-transparent bg-warning-tint text-primary [&>svg]:text-warning",
        danger: "border-transparent bg-danger-tint text-primary [&>svg]:text-danger",
        success: "border-transparent bg-success-tint text-primary [&>svg]:text-success",
      },
    },
    defaultVariants: { tone: "info" },
  },
);

export interface AlertProps extends ComponentProps<"div">, VariantProps<typeof alertVariants> {}

/** A message box. Pass `role="alert"` for errors that need immediate attention. */
export function Alert({ className, tone, role = "status", ...props }: AlertProps) {
  return <div data-slot="alert" role={role} className={cn(alertVariants({ tone }), className)} {...props} />;
}

export function AlertTitle({ className, ...props }: ComponentProps<"p">) {
  return <p data-slot="alert-title" className={cn("font-medium [svg~&]:col-start-2", className)} {...props} />;
}

export function AlertDescription({ className, ...props }: ComponentProps<"div">) {
  return (
    <div data-slot="alert-description" className={cn("text-secondary [svg~&]:col-start-2", className)} {...props} />
  );
}
