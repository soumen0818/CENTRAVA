"use client";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@centrava/ui/react";
import { ChevronsUpDown, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { shellPath } from "../../lib/navigation";
import { useShell } from "./shell-context";

/** Switches organization by URL: the other organization's overview, same environment. */
export function OrgSwitcher() {
  const { organization, organizations, environment } = useShell();
  const router = useRouter();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex w-full items-center justify-between gap-2 rounded-control px-2 py-1.5 text-left hover:bg-elevated"
        aria-label={`Organization: ${organization.name}. Switch organization`}
      >
        <span className="truncate text-label font-semibold">{organization.name}</span>
        <ChevronsUpDown aria-hidden="true" className="size-4 shrink-0 text-secondary" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Organizations</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={organization.slug}
          onValueChange={(slug) => {
            if (slug !== organization.slug) router.push(shellPath(slug, environment));
          }}
        >
          {organizations.map((org) => (
            <DropdownMenuRadioItem key={org.id} value={org.slug}>
              <span className="truncate">{org.name}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => router.push("/onboarding/organization")}>
          <Plus aria-hidden="true" className="size-4" />
          Create an organization
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
