"use client";

import { middleTruncate } from "@centrava/ui";
import { useMembers } from "../settings/members";
import { useShell } from "../shell/shell-context";

/** Who did something: a member by name, an API key by ID, or Centrava itself. */
export function Actor({ actor }: { actor: { type: "system" | "user" | "api_key"; id: string | null } }) {
  const { permissions } = useShell();
  const members = useMembers(actor.type === "user" && permissions.has("members:read"));
  if (actor.type === "system") return "Centrava";
  if (actor.type === "user") {
    const member = members.data?.find(({ user }) => user === actor.id);
    // Someone who left the organization is no longer in the list.
    if (member) return <span className="break-words">{member.name || member.email}</span>;
  }
  return (
    <>
      {actor.type === "user" ? "Former or unknown member " : "API key "}
      <span className="font-mono text-code" title={actor.id ?? undefined}>
        {actor.id ? middleTruncate(actor.id, 8, 4) : null}
      </span>
    </>
  );
}
