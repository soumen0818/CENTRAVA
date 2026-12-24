// @vitest-environment jsdom
import { ROLE_PERMISSIONS } from "@centrava/schemas";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AT, id, list, problem, serve, show } from "../../test/shell";
import { ApiKeysPage } from "./api-keys";
import { DestinationPage } from "./destinations";
import { EventPage } from "./events";
import { QuickStartPage } from "./quick-start";
import { WebhookPage, WebhooksPage } from "./webhooks";

const navigation = vi.hoisted(() => ({ search: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/testnet/developers",
  useSearchParams: () => new URLSearchParams(navigation.search),
  useRouter: () => ({ push: navigation.push }),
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
});
afterEach(() => vi.unstubAllGlobals());

const SECRET = "ck_test_sample_only_not_a_real_key";
const key = {
  id: id("key"),
  object: "api_key",
  name: "Backend",
  environment: "testnet",
  prefix: "ck_test_sample",
  last4: "_key",
  permissions: ["org:read"],
  status: "active",
  created_at: AT,
  last_used_at: null,
  expires_at: null,
  revoked_at: null,
};
const endpoint = {
  id: id("we"),
  object: "webhook_endpoint",
  environment: "testnet",
  url: "https://merchant.example/hooks",
  description: null,
  event_types: [],
  status: "enabled",
  previous_secret_expires_at: null,
  created_at: AT,
  updated_at: AT,
};
const delivery = {
  id: id("wd"),
  object: "webhook_delivery",
  environment: "testnet",
  endpoint: endpoint.id,
  event: id("evt"),
  event_type: "deposit.credited",
  status: "failed",
  attempt_count: 1,
  next_attempt_at: null,
  last_attempt_at: AT,
  created_at: AT,
};

async function fillKeyForm(name = "Backend") {
  const user = userEvent.setup();
  await user.click((await screen.findAllByRole("button", { name: "Create API key" }))[0] as HTMLElement);
  await user.type(screen.getByLabelText("Name"), name);
  await user.click(screen.getByRole("button", { name: "Create key" }));
  return user;
}

describe("a new API key", () => {
  it("shows its secret once, and cannot be closed before it is stored", async () => {
    serve({ "POST /api-keys": Response.json({ ...key, secret: SECRET }, { status: 201 }) });
    const { unmount } = show(<ApiKeysPage />);
    const user = await fillKeyForm();
    expect(await screen.findByText(SECRET)).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.getByText(SECRET)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();

    await user.click(screen.getByLabelText("I have stored it somewhere safe"));
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.documentElement.outerHTML).not.toContain(SECRET);

    // Opening the form again starts empty.
    await user.click(screen.getAllByRole("button", { name: "Create API key" })[0] as HTMLElement);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("");
    expect(document.documentElement.outerHTML).not.toContain(SECRET);
    unmount();
  });

  it("asks to sign in again when the sign-in is old, then continues with what was typed", async () => {
    let fresh = false;
    const requests = serve({
      "POST /api-keys": () =>
        fresh
          ? Response.json({ ...key, secret: SECRET }, { status: 201 })
          : problem(403, "reauthentication_required", "Sign in again."),
      "POST /auth/sign-in/email": () => Response.json({ twoFactorRedirect: true }),
      "POST /auth/two-factor/verify-totp": () => {
        fresh = true;
        return {};
      },
    });
    show(<ApiKeysPage />);
    const user = await fillKeyForm("Payments backend");
    await user.type(await screen.findByLabelText("Password"), "test only password");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.type(await screen.findByLabelText("Code from your authenticator app"), "123 456");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(SECRET)).toBeTruthy();

    const sent = requests.filter((r) => r.method === "POST");
    expect(sent.map((r) => r.path)).toEqual([
      "/api-keys",
      "/auth/sign-in/email",
      "/auth/two-factor/verify-totp",
      "/api-keys",
    ]);
    expect(sent[1]?.body).toEqual({ email: "owner@example.test", password: "test only password" });
    expect(sent[2]?.body).toEqual({ code: "123456" });
    expect(sent[3]?.body).toMatchObject({ name: "Payments backend" });
  });

  it("never asks for permissions the member does not hold", async () => {
    const requests = serve({ "POST /api-keys": Response.json({ ...key, secret: SECRET }, { status: 201 }) });
    show(<ApiKeysPage />, [...ROLE_PERMISSIONS.developer]);
    const user = userEvent.setup();
    await user.click((await screen.findAllByRole("button", { name: "Create API key" }))[0] as HTMLElement);
    await user.type(screen.getByLabelText("Name"), "Everything");
    await user.click(screen.getByLabelText(/^Full access/));
    await user.click(screen.getByRole("button", { name: "Create key" }));
    await screen.findByText(SECRET);
    const permissions = requests
      .filter((r) => r.method === "POST")
      .flatMap((r) => (r.body as { permissions: string[] }).permissions);
    expect(permissions).toContain("webhooks:write");
    expect(permissions).not.toContain("reconciliation:run");
  });
});

it("revoking a key needs its name typed", async () => {
  const requests = serve({ "/api-keys": list([key]), [`/api-keys/${key.id}/revoke`]: { ...key, status: "revoked" } });
  show(<ApiKeysPage />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: /^Revoke ?Backend$/ }));
  const confirm = screen.getByRole("button", { name: "Revoke key" }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  await user.type(screen.getByRole("textbox"), "Backend");
  await user.click(confirm);
  await waitFor(() => expect(requests.some((r) => r.path.endsWith("/revoke"))).toBe(true));
});

describe("webhooks", () => {
  it("never turns 'only these events' with none chosen into 'every event'", async () => {
    const requests = serve({});
    show(<WebhooksPage />);
    const user = userEvent.setup();
    await user.click((await screen.findAllByRole("button", { name: "Add endpoint" }))[0] as HTMLElement);
    const dialog = within(screen.getByRole("dialog"));
    await user.type(dialog.getByLabelText("URL"), "https://merchant.example/hooks");
    await user.click(dialog.getByLabelText("Only these"));
    await user.click(dialog.getByRole("button", { name: "Add endpoint" }));
    expect((await dialog.findByRole("alert")).textContent).toContain("Choose at least one event");
    expect(requests.some((r) => r.method === "POST")).toBe(false);
  });

  it("filters the log by status, and opens the delivery named in the link", async () => {
    navigation.search = `delivery_status=failed&delivery=${delivery.id}`;
    const attempt = {
      attempt_number: 1,
      attempted_at: AT,
      duration_ms: 1234,
      response_status: 400,
      response_body_excerpt: "<b>bad request</b>",
      error_code: null,
    };
    const requests = serve({
      [`/webhook-endpoints/${endpoint.id}`]: endpoint,
      "/webhook-deliveries": list([delivery]),
      [`/webhook-deliveries/${delivery.id}`]: { ...delivery, attempts: [attempt] },
      [`POST /webhook-deliveries/${delivery.id}/retry`]: { ...delivery, status: "pending" },
    });
    show(<WebhookPage id={endpoint.id} />);
    const dialog = within(await screen.findByRole("dialog"));
    expect(await dialog.findByText(/Answered 400/)).toBeTruthy();
    // The receiver's answer is text, never markup.
    expect(dialog.getByText("<b>bad request</b>")).toBeTruthy();
    const log = requests.find((r) => r.path === "/webhook-deliveries");
    expect(log?.searchParams.getAll("status")).toEqual(["failed"]);
    expect(log?.searchParams.get("endpoint")).toBe(endpoint.id);
    fireEvent.click(dialog.getByRole("button", { name: "Retry now" }));
    await waitFor(() => expect(requests.some((r) => r.path.endsWith("/retry"))).toBe(true));
  });

  it("says why Centrava stopped an endpoint, and does not offer a test", async () => {
    serve({ [`/webhook-endpoints/${endpoint.id}`]: { ...endpoint, status: "auto_disabled" } });
    show(<WebhookPage id={endpoint.id} />);
    expect(await screen.findByText(/410 Gone, or every delivery failed for 5 days/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send test event" })).toBeNull();
    expect(screen.getByRole("button", { name: "Enable" })).toBeTruthy();
  });
});

it("an event links to its record, and hides deliveries the role may not see", async () => {
  const event = {
    id: id("evt"),
    object: "event",
    type: "deposit.credited",
    api_version: "2026-12-15",
    created_at: AT,
    environment: "testnet",
    data: { object: { id: id("dep"), object: "deposit" } },
  };
  const requests = serve({ [`/events/${event.id}`]: event });
  show(<EventPage id={event.id} />, [...ROLE_PERMISSIONS.operator]);
  const link = await screen.findByRole("link", { name: id("dep") });
  expect(link.getAttribute("href")).toBe(`/acme/testnet/deposits/${id("dep")}`);
  expect(screen.getByText(/Only owners, admins and developers/)).toBeTruthy();
  expect(requests.some((r) => r.path === "/webhook-deliveries")).toBe(false);
});

it("an archived destination offers no changes", async () => {
  const destination = {
    id: id("dst"),
    object: "destination",
    environment: "testnet",
    network: "stellar:testnet",
    kind: "vault_contract",
    address: `C${"B".repeat(55)}`,
    label: "Old vault",
    status: "archived",
    watch_from_ledger: 7,
    allowed_assets: [{ id: id("ast"), symbol: "XLM", contract_id: `C${"A".repeat(55)}`, decimals: 7 }],
    created_at: AT,
  };
  serve({ [`/destinations/${destination.id}`]: destination });
  show(<DestinationPage id={destination.id} />);
  expect(await screen.findByRole("table", { name: "Accepted assets" })).toBeTruthy();
  for (const name of ["Rename", "Resume", "Archive", "Remove XLM", "Accept"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
});

describe("quick start", () => {
  it("ticks what the API has seen", async () => {
    serve({
      "/api-keys": list([{ ...key, last_used_at: AT }]),
      "/customers": list([{ id: id("cus"), external_ref: "user_42", status: "active" }]),
    });
    show(<QuickStartPage apiUrl="https://api.example.test" />);
    const done = (name: RegExp) => screen.findByRole("heading", { name });
    expect(await done(/^Make your first request ?\(done\)$/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: /^Create a customer ?\(done\)$/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Give them a deposit address" }).closest("li")?.ariaCurrent).toBe(
      "step",
    );
    expect(screen.getByRole("region", { name: "Connect" }).textContent).toContain('"https://api.example.test"');
    expect(screen.getByRole("region", { name: "Create a deposit address" }).textContent).toContain(id("cus"));
  });

  it("keeps the new key on screen when its step is ticked", async () => {
    let created = false;
    serve({
      "GET /api-keys": () => list(created ? [key] : []),
      "POST /api-keys": () => {
        created = true;
        return Response.json({ ...key, secret: SECRET }, { status: 201 });
      },
    });
    show(<QuickStartPage apiUrl={null} />);
    await fillKeyForm();
    expect(await screen.findByText("Manage API keys")).toBeTruthy();
    expect(screen.getByText(SECRET)).toBeTruthy();
  });

  it("asks only for what a viewer may see", async () => {
    const requests = serve({});
    show(<QuickStartPage apiUrl={null} />, [...ROLE_PERMISSIONS.viewer]);
    expect(await screen.findAllByText("Only owners, admins and developers can do this step.")).toHaveLength(2);
    expect(requests.some((r) => /^\/(api-keys|webhook)/.test(r.path))).toBe(false);
  });
});
