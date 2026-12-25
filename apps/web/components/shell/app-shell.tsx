"use client";

import { Button, cn, Logo, Sheet, SheetContent, SheetTitle, ThemeSwitcher } from "@centrava/ui/react";
import { Menu, Search } from "lucide-react";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { CommandMenu } from "./command-menu";
import { EnvironmentBanner } from "./environment-banner";
import { useShell } from "./shell-context";
import { SidebarContent } from "./sidebar";
import { UserMenu } from "./user-menu";

/** The dashboard frame (ux §1): testnet banner, sidebar, top bar, ⌘K menu, then the page. */
export function AppShell({ children }: { children: ReactNode }) {
  const { environment } = useShell();
  const testnet = environment === "testnet"; // the banner above is 31px high
  const pathname = usePathname();
  const [commandOpen, setCommandOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [shortcut, setShortcut] = useState("Ctrl K");

  useEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.userAgent)) setShortcut("⌘K");
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault();
        setCommandOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // A navigation closes the mobile drawer.
  useEffect(() => setDrawerOpen(false), [pathname]);

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:rounded-control focus:bg-surface focus:px-3 focus:py-2 focus:shadow-popover"
      >
        Skip to content
      </a>
      <div className="sticky top-0 z-40">
        <EnvironmentBanner environment={environment} />
      </div>
      <div className="flex flex-1">
        <aside className="hidden w-60 shrink-0 border-r border-subtle bg-sidebar md:block">
          <div className={cn("sticky flex flex-col", testnet ? "top-[31px] h-[calc(100dvh-31px)]" : "top-0 h-dvh")}>
            <SidebarContent />
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 items-center gap-2 border-b border-subtle bg-canvas px-4 md:px-8">
            <Button
              variant="ghost"
              size="icon"
              className="md:hidden"
              aria-label="Open menu"
              onClick={() => setDrawerOpen(true)}
            >
              <Menu />
            </Button>
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="flex h-8 max-w-sm flex-1 cursor-pointer items-center gap-2 rounded-control border border-subtle bg-surface px-3 text-left text-label text-secondary hover:border-strong"
              aria-keyshortcuts="Meta+K Control+K"
            >
              <Search aria-hidden="true" className="size-4 shrink-0" />
              <span className="flex-1 truncate">Search or paste an ID…</span>
              <kbd className="hidden rounded-badge border border-subtle px-1.5 font-mono text-caption sm:inline">
                {shortcut}
              </kbd>
            </button>
            <div className="ml-auto flex items-center gap-2">
              <div className="hidden md:block">
                <ThemeSwitcher />
              </div>
              <UserMenu />
            </div>
          </header>
          <main id="main" tabIndex={-1} className="flex-1 px-4 py-6 outline-none md:px-8 md:py-8">
            <div className="mx-auto max-w-[80rem]">{children}</div>
          </main>
        </div>
      </div>
      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent aria-describedby={undefined}>
          <SheetTitle className="flex h-14 shrink-0 items-center px-5">
            <Logo />
            <span className="sr-only">menu</span>
          </SheetTitle>
          <SidebarContent onNavigate={() => setDrawerOpen(false)} />
          <div className="border-t border-subtle p-3">
            <ThemeSwitcher />
          </div>
        </SheetContent>
      </Sheet>
      <CommandMenu open={commandOpen} onOpenChange={setCommandOpen} />
    </div>
  );
}
