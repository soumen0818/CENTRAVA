// @vitest-environment jsdom
// The reconciliation and exceptions pages: what each result says, and what each role can do.
import { ROLE_PERMISSIONS, type Role } from "@centrava/schemas";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AT,
  id,
  list,
  problem,
  type Routes,
  type SentRequest,
  serve as serveApi,
  show,
  showAs,
} from "../../test/shell";
import { ExceptionPage, ExceptionsPage } from "./exceptions";
import { ReconciliationRunPage, ReconciliationRunsPage, RunReconciliation } from "./reconciliation";

const navigation = vi.hoisted(() => ({ search: "", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/testnet/reconciliation",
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

const XLM = { id: id("ast"), symbol: "XLM", contract_id: `C${"A".repeat(55)}`, decimals: 7 };
const DESTINATION = { id: id("dst"), label: "Main vault", allowed_assets: [XLM] };
const money = (amount: string) => ({ amount, amount_formatted: "" });
const summary = (items: number, discrepancies: number) => ({ items, discrepancies, unbalanced_assets: 0 });
const run = {
  id: id("rec", "2"),
  object: "reconciliation_run",
  environment: "testnet",
  status: "matched",
  status_reason: null,
  scope: { destinations: null, assets: null },
  snapshot_ledger: 900,
  requested_by: { type: "user", id: id("usr") },
  summary: summary(1, 0),
  started_at: AT,
  finished_at: AT,
  items: [] as unknown[],
  asset_checks: [] as unknown[],
};
const item = (status: string, onchain: string, difference: string, ledger: number) => ({
  destination: DESTINATION.id,
  asset: XLM,
  ledger,
  status,
  onchain_balance: money(onchain),
  ledger_balance: money("1000000000"),
  difference: money(difference),
  suspense: money("0"),
  unclassified_outflow: money("0"),
  flags: ["suspense_aged"],
  exception: status === "discrepancy" ? id("exc") : null,
});
const exception = {
  id: id("exc"),
  object: "exception",
  environment: "testnet",
  type: "unmatched_deposit",
  severity: "warning",
  status: "open",
  title: "A deposit could not be attributed",
  subject: { type: "deposit", id: id("dep") },
  details: {
    deposit: id("dep"),
    amount: "5",
    asset: XLM.contract_id,
    reason: "no_routing_id",
    somethingNew: { nested: "kept" },
  } as Record<string, unknown>,
  opened_at: AT,
  resolved_at: null,
  trail: [
    { action: "opened", status: null, note: null, actor: { type: "system", id: null }, created_at: AT },
    {
      action: "status_changed",
      status: "investigating",
      note: "Asked the sender",
      actor: { type: "user", id: id("usr") },
      created_at: AT,
    },
  ],
};
const member = { id: id("mem"), user: id("usr"), name: "Asha", email: "asha@example.test", role: "operator" };

let requests: SentRequest[];
const serve = (routes: Routes) => {
  requests = serveApi({
    "/destinations": list([DESTINATION]),
    "/assets": list([XLM]),
    "/members": list([member]),
    ...routes,
  });
};
const sent = (path: string, method = "GET") => requests.filter((r) => r.path === path && r.method === method);

beforeEach(() => {
  navigation.search = "";
  navigation.push.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("reconciliation run", () => {
  it("shows a difference exactly, and links to the payments since that balance last matched", async () => {
    // That run found something wrong elsewhere, but this balance matched in it.
    const older = {
      ...run,
      id: id("rec", "1"),
      status: "discrepancy",
      items: [item("matched", "1000000000", "0", 800)],
    };
    // It compared another destination only, so it says nothing about this one.
    const other = { ...run, id: id("rec", "0"), scope: { destinations: [id("dst", "9")], assets: null } };
    serve({
      [`/reconciliation-runs/${run.id}`]: {
        ...run,
        status: "discrepancy",
        summary: summary(1, 1),
        items: [item("discrepancy", "999999993", "-7", 900)],
      },
      "/reconciliation-runs": list([other, older]),
      [`/reconciliation-runs/${older.id}`]: older,
    });
    show(<ReconciliationRunPage id={run.id} />);
    expect(await screen.findByText("1 of 1 balance does not match")).toBeTruthy();
    const difference = screen
      .getByRole("heading", { name: "XLM does not match" })
      .closest("[data-slot=card], section") as HTMLElement;
    expect(difference.textContent).toContain("0.0000007 XLM less than the ledger records");
    expect(difference.textContent).toContain("in suspense for more than 7 days");
    const deposits = await within(difference).findByRole("link", { name: "Deposits" });
    await within(difference).findByText(/since it last matched, at ledger 800/);
    expect(deposits.getAttribute("href")).toBe(
      `/acme/testnet/deposits?destination=${DESTINATION.id}&asset=${XLM.id}&ledger_from=801&ledger_to=900`,
    );
    expect(within(difference).getByRole("link", { name: "Work on this difference" }).getAttribute("href")).toBe(
      `/acme/testnet/exceptions/${id("exc")}`,
    );
    expect(sent(`/reconciliation-runs/${other.id}`)).toHaveLength(0);
  });

  it("never calls a run that compared nothing a match", async () => {
    serve({
      [`/reconciliation-runs/${run.id}`]: {
        ...run,
        status: "incomplete",
        status_reason: "indexer_behind",
        summary: summary(0, 0),
      },
    });
    show(<ReconciliationRunPage id={run.id} />);
    expect(await screen.findByText("Nothing was compared")).toBeTruthy();
    expect(screen.getByText(/says nothing about whether your balances match/)).toBeTruthy();
    expect(screen.queryByText("Everything matches")).toBeNull();
  });

  it("follows a run until it has a result", async () => {
    let asked = 0;
    serve({
      [`/reconciliation-runs/${run.id}`]: () =>
        ++asked === 1 ? { ...run, status: "running", summary: summary(0, 0), finished_at: null } : run,
    });
    show(<ReconciliationRunPage id={run.id} />);
    expect(await screen.findByText("Comparing…")).toBeTruthy();
    expect(await screen.findByText("Everything matches", undefined, { timeout: 4_000 })).toBeTruthy();
  });

  it("names who started each run in the list", async () => {
    serve({ "/reconciliation-runs": list([run]) });
    show(<ReconciliationRunsPage />);
    const table = await screen.findByRole("table", { name: "Reconciliation runs" });
    expect(await within(table).findByText("Asha")).toBeTruthy();
    expect(within(table).getByText("All destinations, all assets")).toBeTruthy();
  });
});

describe("starting a reconciliation", () => {
  const open = async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Run reconciliation" }));
    return { user, dialog: within(await screen.findByRole("dialog")) };
  };

  it("compares everything unless told otherwise, then opens the run", async () => {
    serve({ "POST /reconciliation-runs": run });
    show(<RunReconciliation />);
    const { user, dialog } = await open();
    await user.click(dialog.getByRole("button", { name: "Start" }));
    await vi.waitFor(() => expect(navigation.push).toHaveBeenCalledWith(`/acme/testnet/reconciliation/${run.id}`));
    expect(sent("/reconciliation-runs", "POST")[0]?.body).toEqual({});
  });

  it("refuses “Only these” with nothing chosen, instead of comparing everything", async () => {
    serve({ "POST /reconciliation-runs": run });
    show(<RunReconciliation />);
    const { user, dialog } = await open();
    await user.click(dialog.getAllByRole("radio", { name: "Only these" })[0] as HTMLElement);
    await user.click(dialog.getByRole("button", { name: "Start" }));
    expect(dialog.getByRole("alert").textContent).toContain("Choose at least one of the destinations");
    expect(sent("/reconciliation-runs", "POST")).toHaveLength(0);
    await user.click(await dialog.findByRole("checkbox", { name: "Main vault" }));
    await user.click(dialog.getByRole("button", { name: "Start" }));
    await vi.waitFor(() =>
      expect(sent("/reconciliation-runs", "POST")[0]?.body).toEqual({ destinations: [DESTINATION.id] }),
    );
  });

  it("shows why the API refused", async () => {
    serve({ "POST /reconciliation-runs": problem(409, "conflict", "Too many runs are in progress.") });
    show(<RunReconciliation />);
    const { user, dialog } = await open();
    await user.click(dialog.getByRole("button", { name: "Start" }));
    expect(await dialog.findByText(/Too many runs are in progress/)).toBeTruthy();
    expect(navigation.push).not.toHaveBeenCalled();
  });
});

describe("exceptions", () => {
  it("lists what needs someone, unless asked for everything", async () => {
    serve({ "/exceptions": list([exception]) });
    const { unmount } = show(<ExceptionsPage />);
    expect(await screen.findByRole("link", { name: exception.title })).toBeTruthy();
    const statuses = [...(sent("/exceptions")[0]?.searchParams ?? [])].filter(([name]) => name.startsWith("status"));
    expect(statuses.map(([, value]) => value)).toEqual(["open", "investigating"]);
    unmount();

    navigation.search = "exception_status=any&severity=critical&from=2026-12-01";
    serve({ "/exceptions": list([exception]) });
    show(<ExceptionsPage />);
    await screen.findByRole("link", { name: exception.title });
    expect([...(sent("/exceptions")[0]?.searchParams ?? [])]).toEqual([
      ["severity", "critical"],
      ["opened[gte]", "2026-12-01T00:00:00.000Z"],
    ]);
  });

  it("shows exact amounts, links, who did what, and details it does not know", async () => {
    serve({ [`/exceptions/${exception.id}`]: exception });
    show(<ExceptionPage id={exception.id} />);
    expect((await screen.findAllByText("0.0000005 XLM")).length).toBeGreaterThan(0);
    // The deposit is what the exception is about, so it is linked once.
    expect(screen.getByRole("link", { name: id("dep") }).getAttribute("href")).toBe(
      `/acme/testnet/deposits/${id("dep")}`,
    );
    expect(screen.getByText(/The payment named no customer/)).toBeTruthy();
    const history = screen.getByRole("list", { name: "Exception history" });
    expect(history.textContent).toContain("Asked the sender");
    expect(await within(history).findByText("Asha")).toBeTruthy();
    expect(screen.getByText("Something new")).toBeTruthy();
    expect(screen.getByText(/"nested": "kept"/)).toBeTruthy();
  });

  it("does not guess the decimals of a token it does not know", async () => {
    const details = { contractId: `C${"Z".repeat(55)}`, amount: "10000000" };
    serve({ [`/exceptions/${exception.id}`]: { ...exception, type: "unsupported_asset", details } });
    show(<ExceptionPage id={exception.id} />);
    expect(await screen.findByText("10000000 raw units")).toBeTruthy();
  });

  it("closes only with a note, sent once", async () => {
    serve({ [`/exceptions/${exception.id}`]: exception });
    show(<ExceptionPage id={exception.id} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Resolve" }));
    const dialog = within(await screen.findByRole("dialog"));
    const note = dialog.getByLabelText("What was wrong, and how was it fixed?");
    await user.type(note, "   ");
    await user.click(dialog.getByRole("button", { name: "Resolve exception" }));
    expect(sent(`/exceptions/${exception.id}`, "PATCH")).toHaveLength(0);
    await user.type(note, "Refunded the sender");
    await user.click(dialog.getByRole("button", { name: "Resolve exception" }));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(`/exceptions/${exception.id}`, "PATCH").map(({ body }) => body)).toEqual([
      { note: "Refunded the sender", status: "resolved" },
    ]);
  });

  it("a closed one takes notes and nothing else", async () => {
    serve({ [`/exceptions/${exception.id}`]: { ...exception, status: "resolved", resolved_at: AT } });
    show(<ExceptionPage id={exception.id} />);
    expect(await screen.findByRole("button", { name: "Add note" })).toBeTruthy();
    for (const name of ["Resolve", "Dismiss", "Start investigating", "Put back to open"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("links a collective exception to every deposit it collected", async () => {
    const details = { collective: true, count: 41, latest: { deposit: id("dep", "7") } };
    serve({ [`/exceptions/${exception.id}`]: { ...exception, details } });
    show(<ExceptionPage id={exception.id} />);
    const link = await screen.findByRole("link", { name: "See every deposit it collected" });
    expect(link.getAttribute("href")).toBe(`/acme/testnet/deposits?exception=${exception.id}`);
    expect(screen.getByRole("link", { name: id("dep", "7") })).toBeTruthy();
  });
});

describe.each(Object.keys(ROLE_PERMISSIONS) as Role[])("as %s", (role) => {
  const permissions: readonly string[] = [...ROLE_PERMISSIONS[role]];

  it("offers exactly the actions the role has", async () => {
    serve({ [`/exceptions/${exception.id}`]: exception });
    showAs(
      role,
      <>
        <RunReconciliation />
        <ExceptionPage id={exception.id} />
      </>,
    );
    const user = userEvent.setup();
    const investigate = await screen.findByRole("button", { name: "Start investigating" });
    const allowed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-disabled") !== "true";
    expect(allowed("Run reconciliation")).toBe(permissions.includes("reconciliation:run"));
    for (const name of ["Start investigating", "Resolve", "Dismiss", "Add note"]) {
      expect(allowed(name), name).toBe(permissions.includes("exceptions:write"));
    }
    await user.click(investigate);
    expect(sent(`/exceptions/${exception.id}`, "PATCH").map(({ body }) => body)).toEqual(
      permissions.includes("exceptions:write") ? [{ status: "investigating" }] : [],
    );
  });
});
