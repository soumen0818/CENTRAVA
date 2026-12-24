// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { formatLocal } from "../lib/relative-time.js";
import { DataTable } from "./data-table.js";
import { EventTimeline } from "./event-timeline.js";
import { QrCode } from "./qr-code.js";
import { TimeDisplay } from "./time-display.js";

const AT = "2026-12-15T10:21:05.000Z";

describe("DataTable", () => {
  it("is a real table: named, with column headers and a header for each row", () => {
    render(
      <DataTable
        label="Deposits"
        rowKey={(row) => row.id}
        rows={[{ id: "a", amount: "5" }]}
        columns={[
          { id: "id", header: "Deposit", cell: (row) => row.id },
          { id: "amount", header: "Amount", align: "end", cell: (row) => row.amount },
        ]}
      />,
    );
    const table = screen.getByRole("table", { name: "Deposits" });
    expect(within(table).getAllByRole("columnheader")).toHaveLength(2);
    expect(within(table).getByRole("rowheader", { name: "a" })).toBeTruthy();
    expect(within(table).getByRole("cell", { name: "5" }).className).toContain("text-right");
  });
});

describe("TimeDisplay", () => {
  it("is relative in lists, and local time with UTC in detail views", () => {
    const { rerender } = render(<TimeDisplay at={AT} now={new Date("2026-12-15T10:23:05Z")} />);
    expect(screen.getByText("2 min. ago").getAttribute("datetime")).toBe(AT);
    rerender(<TimeDisplay at={AT} format="full" />);
    expect(screen.getByText(/15 Dec 2026, 10:21:05 UTC$/)).toBeTruthy();
    expect(formatLocal(new Date(AT), "Asia/Kolkata")).toMatch(/^15 Dec 2026, 15:51:05 (IST|GMT\+5:30)$/);
  });
});

describe("EventTimeline", () => {
  it("says each step's state in words, not only in colour", () => {
    render(
      <EventTimeline
        label="Deposit history"
        steps={[
          { id: "1", title: "Confirmed", state: "done", at: AT },
          { id: "2", title: "Unmatched", state: "problem" },
          { id: "3", title: "Reconciled", state: "pending" },
        ]}
      />,
    );
    const steps = within(screen.getByRole("list", { name: "Deposit history" })).getAllByRole("listitem");
    expect(steps.map((step) => step.textContent)).toEqual([
      expect.stringContaining("(Done)"),
      expect.stringContaining("(Needs attention)"),
      expect.stringContaining("(Not yet)"),
    ]);
  });
});

describe("QrCode", () => {
  it("draws finder patterns inside a quiet zone, dark on white", () => {
    render(<QrCode value={`W${"A".repeat(68)}`} label="QR code of the deposit address" />);
    const svg = screen.getByRole("img", { name: "QR code of the deposit address" });
    const path = svg.querySelector("path")?.getAttribute("d") ?? "";
    expect(path.startsWith("M4 4h1")).toBe(true); // the first dark module is after 4 light ones
    expect(svg.querySelector("rect")?.getAttribute("fill")).toBe("#ffffff");
  });
});
