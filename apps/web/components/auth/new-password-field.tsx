import { Input, Label } from "@centrava/ui/react";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "../../lib/auth-client";

/** Choosing a password (sign-up, reset and change). Long passphrases are welcome; no character rules. */
export function NewPasswordField({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="password">{label}</Label>
      <Input
        id="password"
        name="password"
        type="password"
        autoComplete="new-password"
        required
        minLength={PASSWORD_MIN_LENGTH}
        maxLength={PASSWORD_MAX_LENGTH}
        aria-describedby="password-hint"
      />
      <p id="password-hint" className="text-caption text-secondary">
        At least {PASSWORD_MIN_LENGTH} characters. A few random words work well.
      </p>
    </div>
  );
}
