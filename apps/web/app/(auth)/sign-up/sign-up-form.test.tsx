// @vitest-environment jsdom
import { LEGAL_VERSION } from "@centrava/schemas/legal";
import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { SignUpForm } from "./sign-up-form";

afterEach(() => vi.unstubAllGlobals());

it("creates an account only after the terms are accepted, and says which version", async () => {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ token: null });
  });
  const user = userEvent.setup();
  render(<SignUpForm next="/dashboard" />);
  await user.type(screen.getByLabelText("Your name"), "New Person");
  await user.type(screen.getByLabelText("Work email"), "new@example.test");
  await user.type(screen.getByLabelText("Password"), "test only password");
  const terms = screen.getByRole("checkbox", { name: /Terms of Service.*Privacy Policy/ });
  expect(terms).toHaveProperty("checked", false); // never ticked in advance

  await user.click(screen.getByRole("button", { name: "Create account" }));
  expect(sent).toEqual([]);

  await user.click(terms);
  await user.click(screen.getByRole("button", { name: "Create account" }));
  expect(await screen.findByText("Check your email")).toBeTruthy();
  expect(sent).toMatchObject([{ email: "new@example.test", acceptedTermsVersion: LEGAL_VERSION }]);
});
