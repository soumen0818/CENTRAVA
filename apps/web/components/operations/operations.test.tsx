// @vitest-environment jsdom
import { PERMISSIONS } from "@centrava/schemas";
import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShellProvider } from "../shell/shell-context";
import { CustomerPage } from "./customers";
import { DepositPage, DepositsPage } from "./deposits";
import { OverviewPage } from "./overview";
import { RequirePermission } from "./page-parts";

const navigation = vi.hoisted(() => ({ search: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/testnet/deposits",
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

const id = (prefix: string, digit = "0") => `${prefix}_${digit.repeat(26)}`;
const ORG = { id: id("org"), slug: "acme", name: "Acme" };
const XLM = { id: id("ast"), symbol: "XLM", contract_id: `C${"A".repeat(55)}`, decimals: 7 };
const AT = "2026-12-15T10:21:05.000Z";
const list = (data: unknown[], next: string | null = null) => ({
  object: "list",
  data,
  has_more: next !== null,
  next_cursor: next,
});

const deposit = {
  id: id("dep"),
  object: "deposit",
  environment: "testnet",
  status: "credited",
  attribution_status: "attributed",
  unmatched_reason: null,
  reconciliation_status: "unreconciled",
  customer: { id: id("cus"), object: "customer", external_ref: "user_8842" },
  deposit_address: id("addr"),
  destination: id("dst"),
  asset: XLM,
  amount: "1250000000",
  amount_formatted: "125",
  network: "stellar:testnet",
  transaction_hash: "ab".repeat(32),
  operation_index: 0,
  event_index: 0,
  ledger: 42,
  ledger_closed_at: AT,
  from: null,
  to: `C${"B".repeat(55)}`,
  routing_kind: "u64",
  routing_value: "7",
  journal_entry: null,
  created_at: AT,
};

const problem = (status: number, code: string, detail: string) =>
  Response.json({ code, detail, status, request_id: "req_test" }, { status });

const INDEXER = {
  object: "indexer_status",
  network: "stellar:testnet",
  status: "ok",
  halt_reason: null,
  latest_ledger: 1_300,
  processed_ledger: 1_300,
  lag_ledgers: 0,
  pending_events: 0,
  updated_at: AT,
};

type Routes = Record<string, unknown>;
let requests: URL[];

/** An API that answers from `routes` (path → body or Response); every other list is empty. */
function serve(routes: Routes) {
  requests = [];
  const answers: Routes = { "/indexer/status": INDEXER, ...routes };
  vi.stubGlobal("fetch", async (input: Request | string, init?: RequestInit) => {
    const url = new URL(new Request(input, init).url);
    requests.push(url);
    const body = answers[url.pathname.replace("/api/v1", "")] ?? list([]);
    return body instanceof Response ? body.clone() : Response.json(body);
  });
}

const called = (path: string) => requests.filter((url) => url.pathname === `/api/v1${path}`);

function show(page: ReactNode, permissions: string[] = [...PERMISSIONS]) {
  return render(
    <ShellProvider
      organization={ORG}
      organizations={[ORG]}
      environment="testnet"
      mainnetEnabled={false}
      permissions={permissions}
      user={{ email: "owner@example.test", name: "Owner" }}
    >
      {page}
    </ShellProvider>,
  );
}

// Node's Request needs absolute URLs; the page's relative ones resolve against the document.
const RealRequest = globalThis.Request;
beforeEach(() => {
  navigation.search = "";
  navigation.push.mockReset();
  vi.stubGlobal(
    "Request",
    class extends RealRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === "string" ? new URL(input, "http://localhost:3000") : input, init);
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("deposit list", () => {
  it("sends the URL's filters to the API and links to older pages with them", async () => {
    navigation.search = "status=credited&from=2026-12-01&to=2026-12-31";
    serve({ "/deposits": list([deposit], id("dep", "1")) });
    show(<DepositsPage />);
    const table = await screen.findByRole("table", { name: "Deposits" });
    expect(within(table).getByText("125 XLM")).toBeTruthy();
    expect(within(table).getByRole("link", { name: "user_8842" }).getAttribute("href")).toBe(
      `/acme/testnet/customers/${id("cus")}`,
    );
    const sent = called("/deposits")[0]?.searchParams;
    expect(sent?.get("status")).toBe("credited");
    expect(sent?.get("created[gte]")).toBe("2026-12-01T00:00:00.000Z");
    expect(sent?.get("created[lt]")).toBe("2027-01-01T00:00:00.000Z");
    expect(screen.getByRole("link", { name: "Older" }).getAttribute("href")).toBe(
      `/acme/testnet/deposits?status=credited&from=2026-12-01&to=2026-12-31&starting_after=${id("dep", "1")}`,
    );
  });

  it("says that a filter in the link was ignored", async () => {
    navigation.search = "destination=dst_nope";
    serve({});
    show(<DepositsPage />);
    expect((await screen.findByRole("alert")).textContent).toContain("ignored: destination");
    expect(called("/deposits")[0]?.searchParams.has("destination")).toBe(false);
  });

  it("does not apply a customer filter that matches nobody", async () => {
    serve({});
    show(<DepositsPage />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Customer (your ID)"), "nobody");
    await user.click(screen.getByRole("button", { name: "Apply filters" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No customer has the ID “nobody”.");
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("shows the API's error with its request ID, never an empty list", async () => {
    serve({ "/deposits": problem(503, "service_unavailable", "The database is busy.") });
    show(<DepositsPage />);
    const alert = await screen.findByRole("alert", undefined, { timeout: 4_000 });
    expect(alert.textContent).toContain("The database is busy.");
    expect(alert.textContent).toContain("req_test");
    expect(screen.queryByText("No deposits yet")).toBeNull();
  });

  it("says how old the data is while the indexer is behind", async () => {
    serve({
      "/indexer/status": { ...INDEXER, status: "behind", processed_ledger: 1_234, lag_ledgers: 66 },
    });
    show(<DepositsPage />);
    expect(await screen.findByText(/Data current to ledger 1,234/)).toBeTruthy();
  });
});

describe("deposit page", () => {
  const delivery = {
    id: id("wd"),
    object: "webhook_delivery",
    event_type: "deposit.credited",
    status: "dead",
    attempt_count: 8,
    last_attempt_at: AT,
  };

  it("shows deliveries, and that none arrived yet", async () => {
    serve({ [`/deposits/${deposit.id}`]: deposit, "/webhook-deliveries": list([delivery]) });
    show(<DepositPage id={deposit.id} />);
    const table = await screen.findByRole("table", { name: "Webhook deliveries" });
    expect(within(table).getByText("Failed permanently")).toBeTruthy();
    expect(screen.getByText("Webhook not delivered yet")).toBeTruthy();
    expect(called("/webhook-deliveries")[0]?.searchParams.get("deposit")).toBe(deposit.id);
  });

  it("asks only for what a viewer may see", async () => {
    serve({ [`/deposits/${deposit.id}`]: deposit });
    show(<DepositPage id={deposit.id} />, ["deposits:read"]);
    expect(await screen.findByText(/Only owners, admins and developers/)).toBeTruthy();
    expect(called("/webhook-deliveries")).toHaveLength(0);
    expect(called(`/deposits/${deposit.id}`)[0]?.searchParams.getAll("expand[]")).toEqual(["evidence"]);
  });

  it("tells a missing deposit from a failure", async () => {
    serve({ [`/deposits/${deposit.id}`]: problem(404, "resource_not_found", "No deposit with this ID.") });
    show(<DepositPage id={deposit.id} />);
    expect(await screen.findByText("This deposit does not exist here", undefined, { timeout: 4_000 })).toBeTruthy();
  });
});

describe("overview", () => {
  it("never adds different assets together", async () => {
    const total = (symbol: string, digit: string, status: string, amount: string, count: number) => ({
      object: "deposit_total",
      asset: { ...XLM, id: id("ast", digit), symbol },
      status,
      count,
      amount,
      amount_formatted: "",
    });
    serve({
      "/deposit-totals": {
        object: "list",
        data: [
          total("USDC", "1", "credited", "10000000", 2),
          total("XLM", "2", "credited", "30000000", 3),
          total("XLM", "2", "unmatched", "70000000", 1),
        ],
      },
    });
    show(<OverviewPage />);
    expect(await screen.findByText("1 USDC")).toBeTruthy();
    expect(screen.getByText("3 XLM")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Deposits" }).parentElement?.textContent).toContain("6");
    expect(screen.getByRole("heading", { name: "Unmatched" }).parentElement?.textContent).toContain("1");
  });
});

describe("permissions", () => {
  it("explains a page the role cannot open, without asking the API", () => {
    serve({});
    show(
      <RequirePermission permission="deposits:read">
        <DepositsPage />
      </RequirePermission>,
      ["org:read"],
    );
    expect(screen.getByText("Your role cannot open this page")).toBeTruthy();
    expect(called("/deposits")).toHaveLength(0);
  });

  it("keeps a viewer from disabling an address", async () => {
    const customer = {
      id: id("cus"),
      external_ref: "user_8842",
      display_name: null,
      metadata: {},
      status: "active",
      created_at: AT,
    };
    const address = {
      id: id("addr"),
      address: `W${"A".repeat(68)}`,
      destination: id("dst"),
      status: "active",
      created_at: AT,
      memo: null,
      instructions: { summary: "Send here." },
    };
    serve({ [`/customers/${customer.id}`]: customer, "/deposit-addresses": list([address]) });
    show(<CustomerPage id={customer.id} />, ["customers:read", "deposit_addresses:read"]);
    const disable = await screen.findByRole("button", { name: "Disable" });
    expect(disable.getAttribute("aria-disabled")).toBe("true");
    await userEvent.setup().click(disable);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
