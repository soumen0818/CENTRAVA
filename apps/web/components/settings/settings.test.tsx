// @vitest-environment jsdom
import { ROLES, type Role } from "@centrava/schemas";
import { render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { visibleNav } from "../../lib/navigation";
import { AT, id, list, problem, serve, show, showAs } from "../../test/shell";
import { RequirePermission } from "../operations/page-parts";
import { AuditLogPage } from "./audit-log";
import { MembersPage } from "./members";
import { OrganizationPage } from "./organization";
import { SecurityPage } from "./security";
import { TwoFactorRequired } from "./two-factor-required";

const navigation = vi.hoisted(() => ({ search: "", push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/testnet/settings",
  useSearchParams: () => new URLSearchParams(navigation.search),
  useRouter: () => ({ push: navigation.push, refresh: navigation.refresh }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
beforeEach(() => {
  navigation.search = "";
  navigation.push.mockReset();
  navigation.refresh.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const organization = {
  id: id("org"),
  object: "organization",
  name: "Acme",
  slug: "acme",
  environment: "testnet",
  mainnet_enabled: false,
  require_two_factor: false,
  created_at: AT,
};
const member = (digit: string, name: string, role: Role, email = `${name.toLowerCase()}@example.test`) => ({
  id: id("mem", digit),
  object: "member",
  user: id("usr", digit),
  email,
  name,
  role,
  two_factor_enabled: false,
  created_at: AT,
});
// The person looking is owner@example.test (test/shell.tsx).
const OWNER = member("0", "Owner", "owner");
const DANA = member("1", "Dana", "viewer");
const invitation = {
  id: id("inv"),
  object: "invitation",
  email: "erin@example.test",
  role: "viewer",
  status: "pending",
  invited_by: OWNER.user,
  expires_at: AT,
  created_at: AT,
};
const session = (twoFactorEnabled: boolean) => ({
  session: { id: "s-current" },
  user: { email: "owner@example.test", twoFactorEnabled },
});

const isDisabled = (element: HTMLElement) => element.getAttribute("aria-disabled") === "true";

describe("what each role sees", () => {
  const MANAGERS: readonly Role[] = ["owner", "admin"];

  it.each(ROLES)("%s: navigation, and the audit log page itself", (role) => {
    serve({});
    const manages = MANAGERS.includes(role);
    const { unmount } = showAs(
      role,
      <RequirePermission permission="audit:read">
        <AuditLogPage />
      </RequirePermission>,
    );
    expect(screen.queryByText("Your role cannot open this page") === null).toBe(manages);
    unmount();
  });

  it.each(ROLES)("%s: members", async (role) => {
    serve({ "/members": list([DANA, OWNER]), "/invitations": list([invitation]) });
    showAs(role, <MembersPage />);
    const table = await screen.findByRole("table", { name: "Members" });
    const pending = await screen.findByRole("table", { name: "Pending invitations" });
    const manages = MANAGERS.includes(role);
    expect(isDisabled(screen.getByRole("button", { name: "Invite someone" }))).toBe(!manages);
    expect(within(table).queryByRole("columnheader", { name: "Actions" }) !== null).toBe(manages);
    expect(within(pending).queryByRole("button", { name: /^Cancel/ }) !== null).toBe(manages);
  });

  it.each(ROLES)("%s: organization settings and the two-factor rule", async (role) => {
    serve({ "/organization": organization, "/auth/get-session": session(true), "/auth/list-sessions": [] });
    const manages = MANAGERS.includes(role);
    const { unmount } = showAs(role, <OrganizationPage />);
    await screen.findByText(id("org"));
    expect(screen.queryByRole("button", { name: "Save name" }) !== null).toBe(manages);
    unmount();

    showAs(role, <SecurityPage />);
    const require = await screen.findByRole("button", { name: "Require it for everyone" });
    // Everyone manages their own account.
    expect(await screen.findByRole("button", { name: "Turn off" })).toBeTruthy();
    await waitFor(() => expect(isDisabled(require)).toBe(!manages));
  });

  it("the navigation offers the audit log only to those who may read it", () => {
    const labels = (permissions: string[]) =>
      visibleNav(new Set(permissions)).flatMap((g) => g.items.map((i) => i.label));
    expect(labels(["audit:read"])).toContain("Audit log");
    expect(labels([])).not.toContain("Audit log");
    expect(labels([])).toContain("Security");
  });
});

describe("members", () => {
  it("lets an admin manage members but not owners, and never offers the owner role", async () => {
    serve({ "/members": list([DANA, OWNER]) });
    showAs("admin", <MembersPage />);
    expect(isDisabled(await screen.findByRole("button", { name: /^Change role\s*of Owner$/ }))).toBe(true);
    expect(screen.getAllByText("Only owners can change or remove an owner.").length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole("button", { name: /^Change role\s*of Dana$/ }));
    const roles = within(screen.getByRole("dialog")).getAllByRole("radio") as HTMLInputElement[];
    expect(roles.map((radio) => radio.value)).toEqual(["admin", "developer", "operator", "viewer"]);
  });

  it("keeps the last owner", async () => {
    serve({ "/members": list([DANA, OWNER]) });
    show(<MembersPage />);
    expect(isDisabled(await screen.findByRole("button", { name: "Leave" }))).toBe(true);
    expect(screen.getAllByText(/needs at least one owner/).length).toBeGreaterThan(0);
  });

  it("invites, signing in again when needed, without losing what was typed", async () => {
    let fresh = false;
    const requests = serve({
      "/members": list([OWNER]),
      "POST /invitations": () =>
        fresh
          ? Response.json(invitation, { status: 201 })
          : problem(403, "reauthentication_required", "Sign in again."),
      "POST /auth/sign-in/email": () => {
        fresh = true;
        return {};
      },
    });
    show(<MembersPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Invite someone" }));
    await user.type(screen.getByLabelText("Email"), "erin@example.test");
    await user.click(screen.getByLabelText(/^Viewer/));
    await user.click(screen.getByRole("button", { name: "Send invitation" }));
    await user.type(await screen.findByLabelText("Password"), "test only password");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(/The link in the email works for 7 days/)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    const sent = requests.filter((r) => r.method === "POST" && r.path === "/invitations");
    expect(sent.map((r) => r.body)).toEqual([1, 2].map(() => ({ email: "erin@example.test", role: "viewer" })));
  });

  it("removes a member after confirming and signing in again", async () => {
    let fresh = false;
    const requests = serve({
      "/members": list([DANA, OWNER]),
      [`DELETE /members/${DANA.id}`]: () =>
        fresh ? DANA : problem(403, "reauthentication_required", "Sign in again."),
      "POST /auth/sign-in/email": () => {
        fresh = true;
        return {};
      },
    });
    show(<MembersPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Remove\s*Dana$/ }));
    await user.click(screen.getByRole("button", { name: "Remove member" }));
    await user.type(await screen.findByLabelText("Password"), "test only password");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(requests.filter((r) => r.method === "DELETE")).toHaveLength(2);
  });
});

describe("two-factor authentication", () => {
  const CODES = ["aaaaa-bbbbb", "ccccc-ddddd"];
  const answers = {
    "POST /auth/two-factor/enable": {
      method: "totp",
      totpURI: "otpauth://totp/Centrava:owner?secret=TESTONLYSECRET&issuer=Centrava",
      backupCodes: CODES,
    },
    "POST /auth/two-factor/verify-totp": {},
  };

  it("is set up with a code, and shows the backup codes only after that, once", async () => {
    let on = false;
    const requests = serve({
      ...answers,
      "/organization": organization,
      "/auth/get-session": () => session(on),
      "/auth/list-sessions": [],
      "POST /auth/two-factor/verify-totp": () => {
        on = true;
        return {};
      },
    });
    show(<SecurityPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Turn on two-factor" }));
    await user.type(screen.getByLabelText("Your password"), "test only password");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("img", { name: /QR code/ })).toBeTruthy();
    expect(screen.queryByText(CODES[0] as string)).toBeNull();
    await user.type(screen.getByLabelText("Code the app shows"), "123 456");
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    expect(await screen.findByText(CODES[0] as string)).toBeTruthy();
    expect(requests.find((r) => r.path.endsWith("verify-totp"))?.body).toEqual({ code: "123456" });

    await user.keyboard("{Escape}");
    expect(screen.getByText(CODES[0] as string)).toBeTruthy();
    await user.click(screen.getByLabelText("I have stored them somewhere safe"));
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("button", { name: "Turn off" })).toBeTruthy();
    expect(document.documentElement.outerHTML).not.toContain(CODES[0]);
  });

  it("can be set up by a member who is kept out until they have it", async () => {
    serve(answers);
    render(<TwoFactorRequired organization="Acme" email="dana@example.test" />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Your password"), "test only password");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByLabelText("Code the app shows")).toBeTruthy();
  });

  it("cannot be required for everyone by someone who does not have it", async () => {
    serve({ "/organization": organization, "/auth/get-session": session(false), "/auth/list-sessions": [] });
    show(<SecurityPage />);
    expect(isDisabled(await screen.findByRole("button", { name: "Require it for everyone" }))).toBe(true);
    expect(screen.getAllByText("Turn on two-factor authentication for your own account first.").length).toBeGreaterThan(
      0,
    );
  });

  it("warns that turning it off locks you out when the organization requires it", async () => {
    serve({
      "/organization": { ...organization, require_two_factor: true },
      "/auth/get-session": session(true),
      "/auth/list-sessions": [],
    });
    show(<SecurityPage />);
    await screen.findByRole("button", { name: "Stop requiring it" });
    await userEvent.click(await screen.findByRole("button", { name: "Turn off" }));
    expect(screen.getByText(/Acme requires it: you cannot open it again/)).toBeTruthy();
  });
});

describe("sessions", () => {
  const row = (name: string, createdAt: string) => ({
    id: name,
    token: `token-of-${name}`,
    createdAt,
    expiresAt: AT,
    ipAddress: "192.0.2.1",
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Safari/537.36",
  });

  it("puts this browser first, without a way to end it, and ends another", async () => {
    let rows = [row("s-other", "2026-12-16T00:00:00.000Z"), row("s-current", AT)];
    const requests = serve({
      "/organization": organization,
      "/auth/get-session": session(false),
      "/auth/list-sessions": () => Response.json(rows),
      "POST /auth/revoke-session": () => {
        rows = rows.slice(1);
        return { status: true };
      },
    });
    show(<SecurityPage />);
    const table = await screen.findByRole("table", { name: "Sessions" });
    await waitFor(() => expect(within(table).getAllByRole("row")[1]?.textContent).toContain("This browser"));
    expect(document.documentElement.outerHTML).not.toContain("token-of-");
    const user = userEvent.setup();
    await user.click(within(table).getByRole("button", { name: /^Sign out\s*Chrome on Linux$/ }));
    await user.click(screen.getByRole("button", { name: "Sign out session" }));
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(2));
    expect(requests.find((r) => r.path === "/auth/revoke-session")?.body).toEqual({ token: "token-of-s-other" });
  });

  it("asks for the password first when the sign-in is old", async () => {
    let fresh = false;
    serve({
      "/organization": organization,
      "/auth/get-session": session(false),
      "/auth/list-sessions": () =>
        fresh ? Response.json([row("s-current", AT)]) : Response.json({ code: "SESSION_NOT_FRESH" }, { status: 403 }),
      "POST /auth/sign-in/email": () => {
        fresh = true;
        return {};
      },
    });
    show(<SecurityPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Show my sessions" }));
    await user.type(screen.getByLabelText("Password"), "test only password");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("table", { name: "Sessions" })).toBeTruthy();
  });
});

it("the audit log names actions in plain language, links records and filters through the URL", async () => {
  navigation.search = `action=member.role_changed&actor=${OWNER.user}&from=2026-12-01`;
  const requests = serve({
    "/members": list([OWNER]),
    "/audit-logs": list([
      {
        id: id("aud"),
        object: "audit_log",
        action: "member.role_changed",
        created_at: AT,
        environment: null,
        actor: { type: "user", id: OWNER.user, label: "owner@example.test" },
        target: { type: "destination", id: id("dst") },
        request_id: "req_sample",
        ip: "192.0.2.1",
        user_agent: "sample agent",
        metadata: { from: "viewer", to: "admin", address: "CVAULT" },
      },
    ]),
  });
  show(<AuditLogPage />);
  const table = await screen.findByRole("table", { name: "Audit log" });
  expect(within(table).getByText("Changed a member's role")).toBeTruthy();
  expect(within(table).getByText("whole organization")).toBeTruthy();
  // The vault's address and the person's are not both just "address".
  expect(within(table).getByText("IP address:").nextSibling?.textContent).toBe("192.0.2.1");
  expect(within(table).getByText("address:").nextSibling?.textContent).toBe("CVAULT");
  expect(within(table).getAllByRole("link")[0]?.getAttribute("href")).toBe(
    `/acme/testnet/developers/destinations/${id("dst")}`,
  );
  const sent = requests.find((r) => r.path === "/audit-logs")?.searchParams;
  expect(sent?.getAll("action")).toEqual(["member.role_changed"]);
  expect(sent?.get("actor")).toBe(OWNER.user);
  expect(sent?.get("created[gte]")).toBe("2026-12-01T00:00:00.000Z");
});

it("renames the organization and updates the shell", async () => {
  const requests = serve({ "/organization": organization });
  show(<OrganizationPage />);
  const user = userEvent.setup();
  const input = await screen.findByLabelText("Name");
  await user.clear(input);
  await user.type(input, "Acme Exchange");
  await user.click(screen.getByRole("button", { name: "Save name" }));
  expect(await screen.findByText("Saved")).toBeTruthy();
  expect(navigation.refresh).toHaveBeenCalledOnce();
  expect(requests.find((r) => r.method === "PATCH")?.body).toEqual({ name: "Acme Exchange" });
});
