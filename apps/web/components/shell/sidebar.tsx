"use client";

import { Badge, cn, Logo } from "@centrava/ui/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { shellPath, visibleNav } from "../../lib/navigation";
import { useOpenExceptions } from "../operations/queries";
import { EnvironmentSwitcher } from "./environment-switcher";
import { IndexerHealth } from "./indexer-health";
import { NavIcon } from "./nav-icon";
import { OrgSwitcher } from "./org-switcher";
import { useShell } from "./shell-context";

/** Sidebar content (desktop column and mobile drawer): switchers, grouped navigation, indexer health. */
export function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { organization, environment, permissions } = useShell();
  const pathname = usePathname();
  const openExceptions = useOpenExceptions();
  const base = shellPath(organization.slug, environment, "");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center px-5 max-md:hidden">
        <Link
          href={`${base}overview`}
          aria-label="Centrava: overview"
          className="rounded-badge"
          {...(onNavigate ? { onClick: onNavigate } : {})}
        >
          <Logo />
        </Link>
      </div>
      <div className="mx-3 mb-1 flex flex-col rounded-card border border-subtle bg-canvas p-1">
        <OrgSwitcher />
        <EnvironmentSwitcher />
      </div>
      <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-2 [scrollbar-width:thin]">
        {visibleNav(permissions).map((group) => (
          <div key={group.label ?? "top"} className="mb-4">
            {group.label ? <h2 className="px-2 pb-1 text-caption text-secondary">{group.label}</h2> : null}
            <ul className="flex flex-col gap-0.5">
              {group.items.map((item) => {
                const href = `${base}${item.path}`;
                const active = pathname === href || pathname.startsWith(`${href}/`);
                return (
                  <li key={item.path}>
                    <Link
                      href={href}
                      {...(onNavigate ? { onClick: onNavigate } : {})}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex items-center gap-2.5 rounded-control px-2 py-1.5 text-label text-secondary hover:bg-elevated hover:text-primary",
                        active && "bg-accent-tint text-primary hover:bg-accent-tint",
                      )}
                    >
                      <NavIcon name={item.icon} className={cn("size-4 shrink-0", active && "text-accent")} />
                      {item.label}
                      {item.path === "exceptions" && openExceptions !== null && openExceptions !== "0" ? (
                        <Badge tone="warning" className="ml-auto">
                          {openExceptions}
                          <span className="sr-only"> open</span>
                        </Badge>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <div className="border-t border-subtle">
        <IndexerHealth />
      </div>
    </div>
  );
}
