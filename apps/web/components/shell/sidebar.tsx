"use client";

import { Badge, cn } from "@centrava/ui/react";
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
      <div className="flex flex-col gap-2 border-b border-subtle p-3">
        <OrgSwitcher />
        <EnvironmentSwitcher />
      </div>
      <nav aria-label="Main" className="flex-1 overflow-y-auto p-3 [scrollbar-width:thin]">
        {visibleNav(permissions).map((group) => (
          <div key={group.label ?? "top"} className="mb-4">
            {group.label ? (
              <h2 className="px-2 pb-1 text-caption font-semibold tracking-wide text-secondary uppercase">
                {group.label}
              </h2>
            ) : null}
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
                        "flex items-center gap-2 rounded-control px-2 py-1.5 text-label text-secondary hover:bg-elevated hover:text-primary",
                        active && "bg-elevated font-semibold text-primary",
                      )}
                    >
                      <NavIcon name={item.icon} className="size-4 shrink-0" />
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
