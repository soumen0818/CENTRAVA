import { Logo } from "@centrava/ui/react";
import { SUPPORT_EMAIL } from "../../lib/contact";
import { docsUrl, REPOSITORY_URL } from "../../lib/env";
import { SiteLink } from "./site-link";

const file = (path: string) => `${REPOSITORY_URL}/blob/main/${path}`;

const GROUPS = [
  {
    title: "Product",
    links: [
      { href: "/product#addresses", label: "Deposit addresses" },
      { href: "/product#ledger", label: "Ledger" },
      { href: "/product#reconciliation", label: "Reconciliation" },
      { href: "/product#exceptions", label: "Exceptions" },
      { href: "/product#status", label: "What works today" },
    ],
  },
  {
    title: "Developers",
    links: [
      { href: docsUrl(), label: "Documentation" },
      { href: docsUrl("/quick-start"), label: "Quick start" },
      { href: docsUrl("/api"), label: "API guide" },
      { href: docsUrl("/guides/webhooks"), label: "Webhooks" },
      { href: `${REPOSITORY_URL}/tree/main/examples/merchant-node`, label: "Example shop" },
      { href: docsUrl("/changelog"), label: "Changelog" },
    ],
  },
  {
    title: "Project",
    links: [
      { href: "/about", label: "About" },
      { href: "/security", label: "Security" },
      { href: REPOSITORY_URL, label: "GitHub" },
      { href: file("docs/plan/implementation-plan.md"), label: "Roadmap" },
      { href: file("CONTRIBUTING.md"), label: "Contribute" },
      { href: `${REPOSITORY_URL}/issues`, label: "Report a problem" },
      { href: `mailto:${SUPPORT_EMAIL}`, label: "Contact" },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-subtle">
      <div className="mx-auto max-w-[76rem] px-5 py-14 sm:px-8">
        <div className="grid gap-12 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="flex max-w-xs flex-col items-start gap-4">
            <SiteLink href="/" aria-label="Centrava home page" className="rounded-control">
              <Logo className="text-[1.25rem]" />
            </SiteLink>
            <p className="text-secondary">The infrastructure behind every transaction. Starting with Stellar.</p>
          </div>
          <nav aria-label="Footer" className="grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-3">
            {GROUPS.map(({ title, links }) => (
              <div key={title}>
                <h2 className="text-label font-semibold">{title}</h2>
                <ul className="mt-3 flex flex-col">
                  {links.map(({ href, label }) => (
                    <li key={label}>
                      <SiteLink
                        href={href}
                        className="inline-block py-1.5 text-body text-secondary underline-offset-4 hover:text-primary hover:underline"
                      >
                        {label}
                      </SiteLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="mt-14 flex flex-col gap-2 border-t border-subtle pt-6 text-label font-normal text-secondary sm:flex-row sm:justify-between sm:gap-8">
          <p>
            Open source under{" "}
            <SiteLink href={file("LICENSE")} className="underline underline-offset-4 hover:text-primary">
              AGPL-3.0
            </SiteLink>
            . The SDK and the vault contract are Apache-2.0.
          </p>
          <p>In early development. Not independently audited.</p>
          <p className="flex gap-5">
            <SiteLink href="/terms" className="underline-offset-4 hover:text-primary hover:underline">
              Terms
            </SiteLink>
            <SiteLink href="/privacy" className="underline-offset-4 hover:text-primary hover:underline">
              Privacy
            </SiteLink>
          </p>
        </div>
      </div>
    </footer>
  );
}
