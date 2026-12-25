"use client";

import { Button, cn, Logo, Sheet, SheetContent, SheetTitle } from "@centrava/ui/react";
import { Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { DASHBOARD_PATH } from "../../lib/navigation";
import { SiteLink } from "./site-link";

const PAGES = [
  { href: "/product", label: "Product" },
  { href: "/developers", label: "Developers" },
  { href: "/security", label: "Security" },
  { href: "/about", label: "About" },
] as const;

interface SiteHeaderProps {
  /** A session cookie is present. Only the button changes; the dashboard checks the session itself. */
  readonly signedIn: boolean;
  readonly docsHref: string;
}

function AccountButtons({ signedIn, className }: { signedIn: boolean; className?: string }) {
  return (
    <div className={cn("items-center gap-2", className)}>
      {signedIn ? (
        <Button asChild>
          <Link href={DASHBOARD_PATH} prefetch={false}>
            Open dashboard
          </Link>
        </Button>
      ) : (
        <>
          <Button asChild variant="ghost">
            <Link href="/sign-in">Sign in</Link>
          </Button>
          <Button asChild>
            <Link href="/sign-up">Create account</Link>
          </Button>
        </>
      )}
    </div>
  );
}

/** The website's navigation: stays at the top while the page scrolls; a drawer on narrow screens. */
export function SiteHeader({ signedIn, docsHref }: SiteHeaderProps) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  // A navigation closes the drawer.
  useEffect(() => setOpen(false), [pathname]);

  return (
    <header className="sticky top-0 z-40 border-b border-subtle bg-canvas">
      <div className="mx-auto flex h-16 max-w-[76rem] items-center gap-8 px-5 sm:px-8">
        <Link href="/" aria-label="Centrava home page" className="rounded-control">
          <Logo className="text-[1.25rem]" />
        </Link>
        <nav aria-label="Main" className="hidden flex-1 lg:block">
          <ul className="flex items-center gap-1">
            {PAGES.map(({ href, label }) => (
              <li key={href}>
                <Link
                  href={href}
                  aria-current={pathname === href ? "page" : undefined}
                  className="rounded-control px-3 py-2 text-body text-secondary transition-colors duration-150 hover:text-primary aria-[current=page]:font-medium aria-[current=page]:text-primary"
                >
                  {label}
                </Link>
              </li>
            ))}
            <li>
              <a
                href={docsHref}
                className="rounded-control px-3 py-2 text-body text-secondary transition-colors duration-150 hover:text-primary"
              >
                Documentation
              </a>
            </li>
          </ul>
        </nav>
        <AccountButtons signedIn={signedIn} className="hidden lg:flex" />
        <Button
          variant="ghost"
          size="icon"
          className="ml-auto size-10 lg:hidden"
          aria-label="Open menu"
          onClick={() => setOpen(true)}
        >
          <Menu />
        </Button>
      </div>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent aria-describedby={undefined}>
          <SheetTitle className="flex h-16 shrink-0 items-center px-5">
            <Logo className="text-[1.25rem]" />
            <span className="sr-only">menu</span>
          </SheetTitle>
          <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-2">
            <ul className="flex flex-col">
              {[...PAGES, { href: docsHref, label: "Documentation" }].map(({ href, label }) => (
                <li key={label}>
                  <SiteLink
                    href={href}
                    aria-current={pathname === href ? "page" : undefined}
                    className="flex h-11 items-center rounded-control px-2 text-[1rem] hover:bg-elevated aria-[current=page]:bg-accent-tint aria-[current=page]:font-medium"
                  >
                    {label}
                  </SiteLink>
                </li>
              ))}
            </ul>
          </nav>
          <AccountButtons
            signedIn={signedIn}
            className="flex flex-col-reverse border-t border-subtle p-4 *:h-11 *:w-full"
          />
        </SheetContent>
      </Sheet>
    </header>
  );
}
