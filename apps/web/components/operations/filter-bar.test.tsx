// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FilterBar, type FilterField } from "./filter-bar";

const push = vi.fn();
vi.mock("next/navigation", () => ({ usePathname: () => "/acme/testnet/deposits", useRouter: () => ({ push }) }));

afterEach(cleanup);

const fields = (vaults: readonly (readonly [string, string])[]): FilterField[] => [
  { kind: "select", name: "status", label: "Status", options: [["unmatched", "Unmatched"]] },
  { kind: "select", name: "destination", label: "Vault", options: vaults },
  { kind: "text", name: "customer", label: "Customer" },
];

it("keeps what a person chose while the list of vaults is still loading", async () => {
  const none = { values: {}, invalid: [] };
  const { rerender } = render(<FilterBar fields={fields([])} filters={none} />);
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "unmatched" } });
  fireEvent.change(screen.getByLabelText("Customer"), { target: { value: "user_1" } });

  rerender(<FilterBar fields={fields([["dst_1", "Main vault"]])} filters={none} />);
  expect(screen.getByLabelText<HTMLSelectElement>("Status").value).toBe("unmatched");
  fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/acme/testnet/deposits?status=unmatched&customer=user_1"));
});

it("shows a vault from the URL by its name once the names are there", () => {
  const chosen = { values: { destination: "dst_1" }, invalid: [] };
  const { rerender } = render(<FilterBar fields={fields([])} filters={chosen} />);
  const select = screen.getByLabelText<HTMLSelectElement>("Vault");
  expect(select.selectedOptions[0]?.textContent).toBe("dst_1");
  rerender(<FilterBar fields={fields([["dst_1", "Main vault"]])} filters={chosen} />);
  expect(screen.getByLabelText<HTMLSelectElement>("Vault").selectedOptions[0]?.textContent).toBe("Main vault");
});
