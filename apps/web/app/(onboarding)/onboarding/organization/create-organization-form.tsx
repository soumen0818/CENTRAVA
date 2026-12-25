"use client";

import { isValidOrganizationSlug } from "@centrava/schemas/organization-slug";
import { Alert, AlertDescription, Button, Input, Label } from "@centrava/ui/react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { authErrorMessage, authPost } from "../../../../lib/auth-client";
import { shellPath } from "../../../../lib/navigation";
import { slugify } from "../../../../lib/slugify";

export function CreateOrganizationForm() {
  const [name, setName] = useState("");
  /** Null while the URL name still follows the organization's name. */
  const [customSlug, setCustomSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const slugInput = useRef<HTMLInputElement>(null);
  // Text typed (or filled in by the browser) before React was ready fired no onChange. Without this, the
  // URL name would stay empty and the form would refuse to continue.
  useEffect(() => {
    if (nameInput.current?.value) setName(nameInput.current.value);
    if (slugInput.current?.value) setCustomSlug(slugInput.current.value);
  }, []);
  const slug = customSlug ?? slugify(name);
  const slugProblem =
    slug !== "" && !isValidOrganizationSlug(slug)
      ? "Use 2–48 lowercase letters, digits or single hyphens. Some words, such as “api”, are reserved."
      : null;

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isValidOrganizationSlug(slug)) return setError(slugProblem ?? "Choose a URL name.");
    setBusy(true);
    setError(null);
    const result = await authPost("/organization/create", { name: name.trim(), slug });
    if (!result.ok) {
      setBusy(false);
      return setError(authErrorMessage(result));
    }
    window.location.assign(shellPath(slug, "testnet", "onboarding"));
  };

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
      {error ? (
        <Alert tone="danger" role="alert">
          <AlertDescription className="text-primary">{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="name">Organization name</Label>
        <Input
          ref={nameInput}
          id="name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="organization"
          required
          maxLength={100}
          autoFocus
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="slug">Name in URLs</Label>
        <Input
          ref={slugInput}
          id="slug"
          value={slug}
          onChange={(event) => setCustomSlug(event.target.value)}
          className="font-mono"
          required
          spellCheck={false}
          autoCapitalize="none"
          aria-invalid={slugProblem !== null}
          aria-describedby="slug-hint"
        />
        <p id="slug-hint" className={`text-caption ${slugProblem ? "text-danger" : "text-secondary"}`}>
          {slugProblem ?? "Shown in the address bar. It cannot be changed later."}
        </p>
      </div>
      <Button type="submit" disabled={busy}>
        {busy ? "Creating…" : "Create organization"}
      </Button>
    </form>
  );
}
