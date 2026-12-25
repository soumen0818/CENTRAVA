// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SignInForm } from "./sign-in-form";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));

afterEach(() => vi.unstubAllGlobals());

const CREDENTIAL = "test only password";

async function signIn(answers: Response[]) {
  const calls: { url: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return answers.shift() ?? new Response(null, { status: 500 });
  });
  const user = userEvent.setup();
  render(<SignInForm next="/dashboard" />);
  await user.type(screen.getByLabelText("Email"), "owner@example.test");
  await user.type(screen.getByLabelText("Password"), CREDENTIAL);
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  return { user, calls };
}

describe("sign-in form", () => {
  it("shows why it failed and stays usable", async () => {
    await signIn([Response.json({ code: "INVALID_EMAIL_OR_PASSWORD" }, { status: 401 })]);
    expect((await screen.findByRole("alert")).textContent).toBe("The email or password is not right.");
    expect(screen.getByRole("button", { name: "Sign in" })).toHaveProperty("disabled", false);
  });

  it("asks for the second factor, or a backup code", async () => {
    const { user, calls } = await signIn([
      Response.json({ twoFactorRedirect: true }),
      Response.json({ code: "INVALID_BACKUP_CODE" }, { status: 401 }),
    ]);
    await screen.findByLabelText("Code from your authenticator app");
    await user.click(screen.getByRole("button", { name: "Use a backup code instead" }));
    await user.type(screen.getByLabelText("Backup code"), "ab cd");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/code is not right/);
    expect(calls[1]).toEqual({ url: "/api/v1/auth/two-factor/verify-backup-code", body: { code: "abcd" } });
  });
});
