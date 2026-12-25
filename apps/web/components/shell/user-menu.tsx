"use client";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@centrava/ui/react";
import { LogOut } from "lucide-react";
import { useState } from "react";
import { API_PROXY_PATH } from "../../lib/api-client";
import { useShell } from "./shell-context";

export function UserMenu() {
  const { user } = useShell();
  const [failed, setFailed] = useState(false);
  const initial = (user.name || user.email).trim().charAt(0).toUpperCase();
  const signOut = async () => {
    setFailed(false);
    // Revokes the session in the API, whose answer clears the cookie. If that fails the member is
    // still signed in, so say so. The full page load then drops every cached page and query.
    const response = await fetch(`${API_PROXY_PATH}/v1/auth/sign-out`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).catch(() => null);
    if (response?.ok) window.location.assign("/sign-in");
    else setFailed(true);
  };
  return (
    <>
      {failed ? (
        <p role="alert" className="text-label text-danger">
          Sign-out failed. You are still signed in.
        </p>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger
          className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-medium bg-elevated text-label font-semibold text-primary hover:border-strong"
          aria-label="Account"
        >
          <span aria-hidden="true">{initial}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="flex flex-col">
            {user.name ? <span className="truncate text-primary">{user.name}</span> : null}
            <span className="truncate font-normal text-secondary">{user.email}</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void signOut()}>
            <LogOut aria-hidden="true" className="size-4" />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
