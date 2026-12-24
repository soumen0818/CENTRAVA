"use client";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@centrava/ui/react";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { lookupJump, resolveJump } from "../../lib/command-jump";
import { shellPath, visibleNav } from "../../lib/navigation";
import { NavIcon } from "./nav-icon";
import { useShell } from "./shell-context";

export interface CommandMenuProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * ⌘K / Ctrl+K: go to any page, or paste an ID (`dep_…`), a transaction hash or a Stellar address
 * to jump straight to it.
 */
export function CommandMenu({ open, onOpenChange }: CommandMenuProps) {
  const { organization, environment, permissions, client } = useShell();
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState(false);
  const [notFound, setNotFound] = useState<string | null>(null);
  const jump = resolveJump(search, organization.slug, environment);

  const close = () => {
    onOpenChange(false);
    setSearch("");
    setNotFound(null);
  };
  const go = (href: string) => {
    close();
    router.push(href);
  };
  const runJump = async () => {
    if (jump === null) return;
    if (jump.kind === "page") return go(jump.href);
    setPending(true);
    setNotFound(null);
    try {
      const href = await lookupJump(jump, client, organization.slug, environment);
      if (href === null) setNotFound(`Nothing in ${environment} matches ${jump.value.slice(0, 8)}…`);
      else go(href);
    } catch {
      setNotFound("The look-up failed. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent className="top-[20%] max-w-xl translate-y-0 overflow-hidden p-0 [&>button]:top-1.5 [&>button]:right-2">
        <DialogTitle className="sr-only">Search or jump</DialogTitle>
        <DialogDescription className="sr-only">
          Type a page name, or paste an ID, a transaction hash or a Stellar address.
        </DialogDescription>
        <Command label="Search or jump" loop>
          <CommandInput
            value={search}
            onValueChange={(value) => {
              setSearch(value);
              setNotFound(null);
            }}
            className="pr-10"
            placeholder="Go to a page, or paste an ID, hash or address…"
          />
          <CommandList className="max-h-[50vh]">
            {jump ? (
              <CommandGroup heading="Jump to" forceMount>
                <CommandItem value={`jump ${search}`} forceMount onSelect={() => void runJump()} disabled={pending}>
                  {pending ? (
                    <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
                  ) : (
                    <ArrowRight aria-hidden="true" className="size-4" />
                  )}
                  <span className="truncate">{jump.label}</span>
                </CommandItem>
              </CommandGroup>
            ) : null}
            {notFound ? (
              <p role="alert" className="px-3 py-2 text-label text-danger">
                {notFound}
              </p>
            ) : null}
            {jump ? null : <CommandEmpty>No page matches. Paste a full ID, hash or address to jump.</CommandEmpty>}
            {visibleNav(permissions).map((group) => (
              <CommandGroup key={group.label ?? "top"} heading={group.label ?? "Pages"}>
                {group.items.map((item) => (
                  <CommandItem
                    key={item.path}
                    value={`${group.label ?? ""} ${item.label}`}
                    onSelect={() => go(shellPath(organization.slug, environment, item.path))}
                  >
                    <NavIcon name={item.icon} className="size-4" />
                    {item.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
