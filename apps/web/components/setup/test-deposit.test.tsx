// @vitest-environment jsdom
import type { DepositAddress, Destination } from "@centrava/sdk/api";
import { screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { id, list, problem, serve, show, showAs } from "../../test/shell";
import { PaymentInstructions } from "./deposit-step";
import { canSendTestDeposit, SendTestDepositButton, TestDepositOutcome, useTestDeposit } from "./test-deposit";

vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/" }));
afterEach(() => vi.unstubAllGlobals());

const HASH = "ab".repeat(32);
const address = {
  id: id("addr"),
  network: "stellar:testnet",
  address: `W${"A".repeat(68)}`,
  instructions: { summary: "Send here." },
} as DepositAddress;
const accepting = (symbol: string, network = "stellar:testnet") =>
  ({
    network,
    allowed_assets: [{ id: id("ast"), symbol, contract_id: `C${"A".repeat(55)}`, decimals: 7 }],
  }) as Destination;
const SEND = `POST /deposit-addresses/${address.id}/test-deposit`;
const sent = { object: "test_deposit", transaction_hash: HASH, ledger: 7 };

function Row() {
  const sending = useTestDeposit(address);
  return (
    <>
      <SendTestDepositButton sending={sending} />
      <TestDepositOutcome sending={sending} />
    </>
  );
}
const press = async () => userEvent.setup().click(await screen.findByRole("button", { name: "Send test deposit" }));

describe("the test deposit button", () => {
  it("is offered only where XLM is accepted, and never on mainnet", () => {
    expect(canSendTestDeposit(accepting("XLM"))).toBe(true);
    expect(canSendTestDeposit(accepting("USDC"))).toBe(false);
    expect(canSendTestDeposit(accepting("XLM", "stellar:mainnet"))).toBe(false);
    expect(canSendTestDeposit(undefined)).toBe(false);
  });

  it("sends one payment and follows it until it is credited", async () => {
    const requests = serve({
      [SEND]: () => Response.json(sent, { status: 201 }),
      "/deposits": list([{ id: id("dep"), status: "credited" }]),
    });
    show(<Row />);
    await press();
    expect(await screen.findByText(/was credited to this customer/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "See the deposit" }).getAttribute("href")).toContain(id("dep"));
    expect(requests.filter((request) => request.method === "POST")).toHaveLength(1);
    const asked = requests.find((request) => request.path === "/deposits");
    expect(asked?.searchParams.get("transaction_hash")).toBe(HASH);
  });

  it("says why nothing was sent, and can be pressed again", async () => {
    serve({ [SEND]: problem(503, "service_unavailable", "Friendbot did not answer.") });
    show(<Row />);
    await press();
    expect((await screen.findByRole("alert")).textContent).toContain("Friendbot did not answer.");
    expect((screen.getByRole("button", { name: "Send test deposit" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("does nothing for a viewer", async () => {
    const requests = serve({});
    showAs("viewer", <Row />);
    await press();
    expect(requests.filter((request) => request.method === "POST")).toHaveLength(0);
  });

  it("leaves the commands when the vault does not accept XLM", () => {
    serve({});
    show(<PaymentInstructions destination={accepting("USDC")} address={address} />);
    expect(screen.queryByRole("button", { name: "Send test deposit" })).toBeNull();
    expect(screen.getByRole("region", { name: "Send a test payment" })).toBeTruthy();
  });
});
