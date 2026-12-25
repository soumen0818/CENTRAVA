import { Logo } from "@centrava/ui/react";
import Link from "next/link";
import type { ReactNode } from "react";
import { SUPPORT_EMAIL } from "../../lib/contact";
import { MatchingBoard } from "../site/matching-board";
import { EnvironmentBanner } from "./environment-banner";

const LINKS = [
  { href: "/terms", label: "Terms of Service" },
  { href: "/privacy", label: "Privacy Policy" },
  { href: `mailto:${SUPPORT_EMAIL}`, label: "Contact support" },
];

const FACTS = [
  {
    title: "Your keys stay yours",
    text: "Customers pay into your own vault. Centrava has no key that can move funds.",
  },
  { title: "Every entry balances", text: "The database refuses one that does not. Nothing is edited or deleted." },
  { title: "Practise freely", text: "This is Stellar’s test network. Nothing you do here costs real money." },
];

/** Pages outside an organization: the form on one side, what the product does on the other. */
export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <EnvironmentBanner environment="testnet" />
      <div className="grid flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="mx-auto flex w-full max-w-md flex-col px-6 py-12 sm:justify-center">
          {/* The logo heads the form's own column, so both share one left edge. */}
          <Link href="/" aria-label="Centrava home page" className="mb-10 self-start rounded-control">
            <Logo className="text-[1.5rem]" />
          </Link>
          <main className="flex flex-col gap-6">{children}</main>
          <footer className="mt-10 border-t border-subtle pt-5">
            <ul className="flex flex-wrap gap-x-5 gap-y-1 text-label font-normal text-secondary">
              {LINKS.map(({ href, label }) => (
                <li key={href}>
                  <a href={href} className="inline-block py-1 underline-offset-4 hover:text-primary hover:underline">
                    {label}
                  </a>
                </li>
              ))}
            </ul>
          </footer>
        </div>
        <aside
          aria-label="About Centrava"
          className="hidden flex-col justify-center bg-brand-panel px-12 py-10 text-brand-panel lg:flex xl:px-16"
        >
          <div className="mx-auto flex w-full max-w-[36rem] flex-col gap-8">
            <p className="text-[1.75rem] leading-[1.2] font-semibold tracking-[-0.035em] xl:text-[2.125rem]">
              <span className="block text-balance">Know whose deposit it is.</span>
              <span className="block text-balance text-brand-panel-muted">Prove that every balance is right.</span>
            </p>
            <MatchingBoard compact />
            <dl className="grid grid-cols-3 gap-6 border-t border-[rgb(255_255_255/0.16)] pt-6 [@media(max-height:840px)]:hidden">
              {FACTS.map(({ title, text }) => (
                <div key={title} className="flex flex-col gap-1.5">
                  <dt className="font-medium">{title}</dt>
                  <dd className="text-label leading-5 font-normal text-brand-panel-muted">{text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </aside>
      </div>
    </div>
  );
}
