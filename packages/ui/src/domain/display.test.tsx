import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { AddressDisplay } from "./address-display.js";
import { AmountDisplay } from "./amount-display.js";
import { AssetBadge } from "./asset-badge.js";
import { HashDisplay } from "./hash-display.js";
import { StatusBadge } from "./status-badge.js";

const CONTRACT = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const TX = "4b6f1c0e2d9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c";

describe("StatusBadge", () => {
  it("shows an icon and the label, never colour alone", () => {
    render(<StatusBadge kind="deposit" status="unmatched" />);
    const badge = screen.getByText("Unmatched");
    expect(badge.querySelector("svg")).not.toBeNull();
    expect(badge.getAttribute("data-status")).toBe("unmatched");
    expect(badge.className).toContain("text-warning");
  });

  it("explains the status in a tooltip", async () => {
    const user = userEvent.setup();
    render(<StatusBadge kind="webhookDelivery" status="dead" />);
    await user.hover(screen.getByText("Failed permanently"));
    expect((await screen.findByRole("tooltip")).textContent).toContain("Failed 8 times");
  });
});

describe("AmountDisplay", () => {
  it("shows full precision with the asset code by default", () => {
    render(<AmountDisplay raw="1250000000" decimals={7} asset="USDC" />);
    expect(screen.getByText("125.0000000 USDC")).toBeTruthy();
  });

  it("trims trailing zeros in lists and keeps the exact value reachable by keyboard", async () => {
    const user = userEvent.setup();
    render(<AmountDisplay raw="-12500000000000" decimals={7} asset="USDC" precision="trimmed" />);
    const amount = screen.getByText("\u22121,250,000 USDC");
    expect(amount.getAttribute("tabindex")).toBe("0");
    await user.tab();
    const tip = await screen.findByRole("tooltip");
    expect(tip.textContent).toContain("Exact: \u22121,250,000.0000000 USDC");
    expect(tip.textContent).toContain("Raw units: -12500000000000");
  });

  it("adds no tab stop when nothing is hidden", () => {
    render(<AmountDisplay raw="1250000001" decimals={7} asset="XLM" precision="trimmed" />);
    expect(screen.getByText("125.0000001 XLM").hasAttribute("tabindex")).toBe(false);
  });
});

describe("AddressDisplay / HashDisplay", () => {
  it("middle-truncates for sight, gives screen readers the full value, and copies it", async () => {
    const user = userEvent.setup();
    render(<AddressDisplay address={CONTRACT} />);
    expect(screen.getByText("CDLZ…CYSC").getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText(CONTRACT).className).toContain("sr-only");
    expect(screen.getByTitle("Contract (C…)").textContent).toBe("C");
    await user.click(screen.getByRole("button", { name: "Copy address" }));
    expect(await navigator.clipboard.readText()).toBe(CONTRACT);
    expect(await screen.findByText("Copied")).toBeTruthy();
  });

  it("shows the full value in detail views", () => {
    render(<AddressDisplay address={CONTRACT} truncate={false} showKind={false} />);
    expect(screen.getByText(CONTRACT).className).not.toContain("sr-only");
    expect(screen.queryByTitle("Contract (C…)")).toBeNull();
  });

  it("links to the explorer in a new tab, safely", () => {
    const url = `https://stellar.expert/explorer/testnet/tx/${TX}`;
    render(<HashDisplay hash={TX} explorerUrl={url} />);
    expect(screen.getByText("4b6f1c…5a4b3c")).toBeTruthy();
    const link = screen.getByRole("link", { name: /View transaction hash in explorer/ });
    expect(link.getAttribute("href")).toBe(url);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("has no explorer link on a local network", () => {
    render(<HashDisplay hash={TX} explorerUrl={null} />);
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("AssetBadge", () => {
  it("shows the code and issuer domain", () => {
    render(<AssetBadge code="USDC" issuerDomain="centre.io" verified />);
    expect(screen.getByText("USDC")).toBeTruthy();
    expect(screen.getByText("centre.io")).toBeTruthy();
    expect(screen.queryByText("Unverified")).toBeNull();
  });

  it("warns in words, not just colour, for a contract that is not allow-listed", async () => {
    const user = userEvent.setup();
    const { container } = render(<AssetBadge code="USDC" verified={false} />);
    const warning = within(container).getByText("Unverified");
    await user.tab();
    expect(document.activeElement).toBe(warning);
    expect((await screen.findByRole("tooltip")).textContent).toContain("never credited");
  });
});
