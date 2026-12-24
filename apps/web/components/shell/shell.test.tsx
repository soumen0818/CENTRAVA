// @vitest-environment jsdom
import { PERMISSIONS } from "@centrava/schemas";
import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentName } from "../../lib/navigation";
import { AppShell } from "./app-shell";
import { describeIndexer } from "./indexer-health";
import { ShellProvider } from "./shell-context";

const navigation = vi.hoisted(() => ({ pathname: "/acme/testnet/deposits", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push, replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const ID = "0".repeat(26);
const ORG = { id: `org_${ID}`, slug: "acme", name: "Acme Exchange" };
const BETA = { id: `org_${"1".repeat(26)}`, slug: "beta", name: "Beta Payments" };

function renderShell({
  environment = "testnet",
  permissions = [...PERMISSIONS].filter((p) => p !== "indexer:read"),
  mainnetEnabled = false,
}: {
  environment?: EnvironmentName;
  permissions?: string[];
  mainnetEnabled?: boolean;
} = {}) {
  return render(
    <ShellProvider
      organization={ORG}
      organizations={[ORG, BETA]}
      environment={environment}
      mainnetEnabled={mainnetEnabled}
      permissions={permissions}
      memberRole="owner"
      user={{ email: "owner@example.test", name: "Owner" }}
    >
      <AppShell>
        <h1>Page content</h1>
      </AppShell>
    </ShellProvider>,
  );
}

beforeEach(() => {
  navigation.pathname = "/acme/testnet/deposits";
  navigation.push.mockReset();
});

describe("app shell", () => {
  it("always shows the testnet banner on testnet, and none on mainnet", () => {
    const { unmount } = renderShell();
    expect(screen.getByTestId("environment-banner")).toHaveProperty("textContent", expect.stringContaining("Testnet"));
    unmount();
    navigation.pathname = "/acme/mainnet/deposits";
    renderShell({ environment: "mainnet", mainnetEnabled: true });
    expect(screen.queryByTestId("environment-banner")).toBeNull();
  });

  it("has landmarks, a skip link and the current page marked", () => {
    renderShell();
    expect(screen.getByRole("main")).toHaveProperty("id", "main");
    expect(screen.getByRole("link", { name: "Skip to content" }).getAttribute("href")).toBe("#main");
    const nav = screen.getAllByRole("navigation", { name: "Main" })[0] as HTMLElement;
    const deposits = within(nav).getByRole("link", { name: "Deposits" });
    expect(deposits.getAttribute("href")).toBe("/acme/testnet/deposits");
    expect(deposits.getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: "Customers" }).getAttribute("aria-current")).toBeNull();
  });

  it("shows only the pages a member may use", () => {
    renderShell({ permissions: ["org:read", "deposits:read"] });
    const nav = screen.getAllByRole("navigation", { name: "Main" })[0] as HTMLElement;
    expect(within(nav).getByRole("link", { name: "Deposits" })).toBeTruthy();
    expect(within(nav).queryByRole("link", { name: "Customers" })).toBeNull();
    expect(within(nav).queryByRole("link", { name: "API keys" })).toBeNull();
    expect(within(nav).queryByText("Developers")).toBeTruthy(); // Quick start needs no permission
  });

  it("switches environment by URL, keeping the page; mainnet is disabled until enabled", async () => {
    const user = userEvent.setup();
    const { unmount } = renderShell();
    await user.click(screen.getByRole("button", { name: /Environment: Testnet/ }));
    const mainnet = await screen.findByRole("menuitemradio", { name: /Mainnet/ });
    expect(mainnet.getAttribute("aria-disabled")).toBe("true");
    expect(mainnet.textContent).toContain("Not enabled for this organization");
    await user.keyboard("{Escape}");
    unmount();

    renderShell({ mainnetEnabled: true });
    await user.click(screen.getByRole("button", { name: /Environment: Testnet/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: /Mainnet/ }));
    expect(navigation.push).toHaveBeenCalledWith("/acme/mainnet/deposits");
  });

  it("switches organization by URL", async () => {
    const user = userEvent.setup();
    renderShell();
    await user.click(screen.getByRole("button", { name: /Organization: Acme Exchange/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Beta Payments" }));
    expect(navigation.push).toHaveBeenCalledWith("/beta/testnet/overview");
  });

  it("opens the command menu with Ctrl+K and jumps to a pasted ID", async () => {
    const user = userEvent.setup();
    renderShell();
    await user.keyboard("{Control>}k{/Control}");
    const input = await screen.findByPlaceholderText(/paste an ID/);
    await user.click(input);
    await user.paste(`dep_${ID}`);
    const jump = await screen.findByRole("option", { name: `Open deposit dep_${ID}` });
    expect(jump).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(navigation.push).toHaveBeenCalledWith(`/acme/testnet/deposits/dep_${ID}`);
  });

  it("goes to a page from the command menu by name", async () => {
    const user = userEvent.setup();
    renderShell();
    await user.click(screen.getByRole("button", { name: /Search or paste an ID/ }));
    await user.keyboard("webhooks");
    await user.click(await screen.findByRole("option", { name: /Webhooks/ }));
    expect(navigation.push).toHaveBeenCalledWith("/acme/testnet/developers/webhooks");
  });
});

describe("signing out", () => {
  it("says so when it fails, instead of pretending", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 502 }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    renderShell();
    await user.click(screen.getByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    expect((await screen.findByRole("alert")).textContent).toContain("still signed in");
    expect(fetch).toHaveBeenCalledWith("/api/v1/auth/sign-out", expect.objectContaining({ method: "POST" }));
    vi.unstubAllGlobals();
  });
});

describe("indexer health", () => {
  const base = {
    object: "indexer_status",
    network: "stellar:testnet",
    halt_reason: null,
    latest_ledger: 100,
    processed_ledger: 100,
    lag_ledgers: 0,
    pending_events: 0,
    updated_at: null,
  } as const;

  it("says in plain words how far behind the indexer is", () => {
    expect(describeIndexer({ ...base, status: "ok" })).toEqual({ label: "Indexer up to date", tone: "success" });
    expect(describeIndexer({ ...base, status: "behind", lag_ledgers: 240 })).toEqual({
      label: "Indexer 240 ledgers behind (about 20 min)",
      tone: "warning",
    });
    expect(describeIndexer({ ...base, status: "halted", halt_reason: "gap" }).tone).toBe("danger");
    expect(describeIndexer({ ...base, status: "unknown" }).tone).toBe("neutral");
  });

  it("is not shown to members without indexer:read", () => {
    renderShell({ permissions: ["org:read"] });
    expect(screen.queryByText(/Indexer/)).toBeNull();
  });
});
