import { cn } from "@centrava/ui/react";
import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { SiteLink } from "./site-link";

// The website's own sizes. The dashboard's text is small because people work in it all day; here people read.

export function Container({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mx-auto w-full max-w-[76rem] px-5 sm:px-8", className)}>{children}</div>;
}

/** A band of the page. `raised` sets it apart with the surface colour. */
export function Section({
  id,
  raised = false,
  children,
  className,
}: {
  id?: string;
  raised?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section id={id} className={cn("scroll-mt-16", raised && "border-y border-subtle bg-surface")}>
      <Container className={cn("py-16 md:py-24", className)}>{children}</Container>
    </section>
  );
}

export function Heading({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <h2
      className={cn(
        "max-w-[22ch] text-[1.75rem] leading-[1.15] font-semibold tracking-[-0.03em] text-balance md:text-[2.375rem]",
        className,
      )}
    >
      {children}
    </h2>
  );
}

export function SubHeading({ children }: { children: ReactNode }) {
  return <h3 className="text-[1.25rem] leading-7 font-semibold tracking-[-0.02em]">{children}</h3>;
}

export function Prose({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "flex max-w-[60ch] flex-col gap-4 text-pretty text-[1.0625rem] leading-7 text-secondary",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** The top of every page but the first: one title and one paragraph. */
export function PageIntro({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Container className="pt-16 pb-12 md:pt-24 md:pb-16">
      <h1 className="max-w-[20ch] text-[2.25rem] leading-[1.08] font-semibold tracking-[-0.04em] text-balance md:text-[3.25rem]">
        {title}
      </h1>
      <Prose className="mt-6 text-[1.125rem] leading-[1.875rem]">{children}</Prose>
    </Container>
  );
}

const BUTTONS = {
  primary: "bg-button-primary text-button-primary hover:brightness-110",
  secondary: "border border-medium bg-surface text-primary hover:border-strong hover:bg-elevated",
  // On the petrol panel, which is dark in both themes.
  "on-brand": "bg-[#f2f8f7] text-[#083a40] hover:bg-white focus-visible:outline-[#f2f8f7]",
  "on-brand-secondary":
    "border border-[rgb(255_255_255/0.45)] text-brand-panel hover:bg-[rgb(255_255_255/0.08)] focus-visible:outline-[#f2f8f7]",
};

export function SiteButton({
  href,
  variant = "primary",
  children,
}: {
  href: string;
  variant?: keyof typeof BUTTONS;
  children: ReactNode;
}) {
  return (
    <SiteLink
      href={href}
      className={cn(
        "inline-flex h-11 items-center justify-center rounded-control px-5 text-[0.9375rem] font-medium transition-colors duration-150 ease-standard",
        BUTTONS[variant],
      )}
    >
      {children}
    </SiteLink>
  );
}

/** A link on its own line, to more about the same thing. */
export function MoreLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <SiteLink
      href={href}
      className="inline-flex items-center gap-1.5 self-start text-[0.9375rem] font-medium text-info underline-offset-4 hover:underline"
    >
      {children}
      <ArrowRight aria-hidden="true" className="size-4" />
    </SiteLink>
  );
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <SiteLink href={href} className="text-info underline underline-offset-4 hover:no-underline">
      {children}
    </SiteLink>
  );
}

/** Question and answer, or term and explanation: one row each, with a line between. `stacked`: text below title. */
export function Rows({
  rows,
  stacked = false,
}: {
  rows: readonly { title: string; text: ReactNode }[];
  stacked?: boolean;
}) {
  return (
    <dl className="border-t border-medium">
      {rows.map(({ title, text }) => (
        <div
          key={title}
          className={cn(
            "grid gap-x-12 gap-y-2 border-b border-subtle py-6",
            !stacked && "md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]",
          )}
        >
          <dt className="text-[1.125rem] leading-7 font-medium tracking-[-0.01em]">{title}</dt>
          <dd className="max-w-[60ch] text-pretty text-[1.0625rem] leading-7 text-secondary">{text}</dd>
        </div>
      ))}
    </dl>
  );
}
