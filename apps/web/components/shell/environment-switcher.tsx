"use client";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  ENVIRONMENT_LABELS,
} from "@centrava/ui/react";
import { ChevronsUpDown } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { ENVIRONMENTS, isEnvironment, switchEnvironmentPath } from "../../lib/navigation";
import { useShell } from "./shell-context";

/**
 * The environment lives in the URL (`/acme/testnet/...`), so a link or a reload keeps it and two
 * tabs can show different environments. Mainnet stays disabled until the organization enables it.
 */
export function EnvironmentSwitcher() {
  const { environment, mainnetEnabled } = useShell();
  const pathname = usePathname();
  const router = useRouter();
  const dot = environment === "testnet" ? "bg-warning" : "bg-success";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex w-full items-center justify-between gap-2 rounded-control px-2 py-1.5 text-label hover:bg-elevated"
        aria-label={`Environment: ${ENVIRONMENT_LABELS[environment]}. Switch environment`}
      >
        <span className="flex items-center gap-2">
          <span aria-hidden="true" className="flex size-5 items-center justify-center">
            <span className={`size-2 rounded-full ${dot}`} />
          </span>
          {ENVIRONMENT_LABELS[environment]}
        </span>
        <ChevronsUpDown aria-hidden="true" className="size-3.5 shrink-0 text-secondary" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Environment</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={environment}
          onValueChange={(value) => {
            if (isEnvironment(value) && value !== environment) router.push(switchEnvironmentPath(pathname, value));
          }}
        >
          {ENVIRONMENTS.map((env) => {
            const disabled = env === "mainnet" && !mainnetEnabled;
            return (
              <DropdownMenuRadioItem key={env} value={env} disabled={disabled}>
                <span className="flex flex-col">
                  <span>{ENVIRONMENT_LABELS[env]}</span>
                  {disabled ? (
                    <span className="text-caption text-secondary">Not enabled for this organization</span>
                  ) : null}
                </span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
