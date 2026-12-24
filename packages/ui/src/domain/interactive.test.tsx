import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Button } from "../primitives/button.js";
import { CodeSnippet } from "./code-snippet.js";
import { ConfirmActionDialog, type ConfirmActionDialogProps } from "./confirm-action-dialog.js";
import { PermissionGate } from "./permission-gate.js";
import { SecretReveal } from "./secret-reveal.js";
import { EmptyState, ErrorState, StaleDataNotice } from "./states.js";

// Obviously fake and low-entropy, so secret scanners stay strict.
const SECRET = `whsec_${"testonly".repeat(4)}`;

describe("SecretReveal", () => {
  it("shows the secret once and cannot bring it back after confirmation", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const { container } = render(<SecretReveal secret={SECRET} name="Webhook signing secret" onDone={onDone} />);
    expect(screen.getByText(SECRET)).toBeTruthy();
    // The secret appears only as text, never in an attribute.
    expect(container.innerHTML.split(SECRET)).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Copy webhook signing secret" }));
    expect(await navigator.clipboard.readText()).toBe(SECRET);

    const done = screen.getByRole("button", { name: "Done" });
    expect((done as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByLabelText("I have stored it somewhere safe"));
    await user.click(done);

    expect(onDone).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain(SECRET);
    expect(container.innerHTML).not.toContain(SECRET);
    expect(screen.getByText("Webhook signing secret hidden")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("asks the browser to warn before leaving with the secret unconfirmed", () => {
    render(<SecretReveal secret={SECRET} name="API key" onDone={() => {}} />);
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe("CodeSnippet", () => {
  const samples = [
    { id: "curl", label: "cURL", code: "curl https://api.example/v1/customers" },
    { id: "node", label: "Node.js", code: "await centrava.customers.create()" },
  ] as const;

  it("switches language with the keyboard and copies the visible sample", async () => {
    const user = userEvent.setup();
    render(
      <CodeSnippet title="Create a customer" samples={[...samples] as [(typeof samples)[0], (typeof samples)[1]]} />,
    );
    expect(screen.getByRole("tab", { name: "cURL" }).getAttribute("aria-selected")).toBe("true");
    await user.click(screen.getByRole("tab", { name: "cURL" }));
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Node.js" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("region", { name: "Create a customer (Node.js)" }).textContent).toContain(
      "centrava.customers",
    );
    await user.click(screen.getByRole("button", { name: "Copy Node.js code: Create a customer" }));
    expect(await navigator.clipboard.readText()).toBe(samples[1].code);
  });

  it("renders a single sample without tabs", () => {
    render(<CodeSnippet title="Install" samples={[{ id: "sh", label: "Shell", code: "pnpm add @centrava/sdk" }]} />);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByText("pnpm add @centrava/sdk")).toBeTruthy();
  });
});

function DialogHarness(props: Partial<ConfirmActionDialogProps>) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <span data-testid="state">{open ? "open" : "closed"}</span>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        title="Revoke API key 'Backend prod' in Testnet?"
        description="Requests using this key will fail immediately. This cannot be undone."
        confirmLabel="Revoke key"
        environment="testnet"
        onConfirm={() => {}}
        {...props}
      />
    </>
  );
}

describe("ConfirmActionDialog", () => {
  it("requires the exact confirmation text before acting", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<DialogHarness confirmationText="Backend prod" onConfirm={onConfirm} />);
    expect(screen.getByRole("alertdialog", { name: /Revoke API key/ })).toBeTruthy();
    expect(screen.getByText("Testnet")).toBeTruthy();
    // Focus starts on Cancel, the safe choice.
    expect(document.activeElement?.textContent).toBe("Cancel");

    const revoke = screen.getByRole("button", { name: "Revoke key" }) as HTMLButtonElement;
    const input = screen.getByLabelText(/to confirm/);
    await user.type(input, "backend prod");
    expect(revoke.disabled).toBe(true);
    await user.clear(input);
    await user.type(input, "Backend prod");
    expect(revoke.disabled).toBe(false);
    await user.click(revoke);
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(screen.getByTestId("state").textContent).toBe("closed");
  });

  it("offers a way to fix the cause, then runs the action again", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn().mockRejectedValueOnce(new Error("sign in first")).mockResolvedValueOnce(undefined);
    render(
      <DialogHarness
        onConfirm={onConfirm}
        recover={(cause, retry) =>
          (cause as Error).message === "sign in first" ? (
            <button type="button" onClick={retry}>
              Sign in
            </button>
          ) : null
        }
      />,
    );
    await user.click(screen.getByRole("button", { name: "Revoke key" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Revoke key" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("state").textContent).toBe("closed");
  });

  it("stays open and shows the error when the action fails", async () => {
    const user = userEvent.setup();
    render(
      <DialogHarness
        onConfirm={async () => {
          throw new Error("You no longer have permission to revoke keys.");
        }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Revoke key" }));
    expect((await screen.findByRole("alert")).textContent).toContain("no longer have permission");
    expect(screen.getByTestId("state").textContent).toBe("open");
  });

  it("repeats Mainnet inside the dialog and cancels with Esc", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<DialogHarness environment="mainnet" onConfirm={onConfirm} />);
    expect(screen.getByText("Mainnet")).toBeTruthy();
    expect(screen.getByText(/This affects Mainnet/)).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("state").textContent).toBe("closed");
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe("states", () => {
  it("EmptyState explains what will appear", () => {
    render(
      <EmptyState
        title="No deposits yet"
        description="Deposits appear here when a customer sends funds to a deposit address."
        action={<Button>Create deposit address</Button>}
      />,
    );
    expect(screen.getByRole("heading", { name: "No deposits yet" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create deposit address" })).toBeTruthy();
  });

  it("ErrorState announces the error with the request ID and a retry", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(<ErrorState message="The API did not answer." requestId="req_01jabc" onRetry={onRetry} />);
    expect(screen.getByRole("alert").textContent).toContain("req_01jabc");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Copy request ID" }));
    expect(await navigator.clipboard.readText()).toBe("req_01jabc");
  });

  it("StaleDataNotice says how current the data is", () => {
    const now = new Date("2026-12-15T10:25:05Z");
    render(<StaleDataNotice status="behind" ledger={1234567} asOf={new Date("2026-12-15T10:21:05Z")} now={now} />);
    expect(screen.getByText(/Data current to ledger 1,234,567/).textContent).toContain("4 min. ago");
    expect(screen.getByText(/Indexer delayed/)).toBeTruthy();
    expect(screen.getByText("4 min. ago").getAttribute("title")).toBe("15 Dec 2026, 10:21:05 UTC");
  });
});

describe("PermissionGate", () => {
  it("renders the action unchanged when allowed", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <PermissionGate allowed reason="Only admins can revoke keys.">
        <Button onClick={onClick}>Revoke</Button>
      </PermissionGate>,
    );
    await user.click(screen.getByRole("button", { name: "Revoke" }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("keeps a forbidden action focusable but inert, and explains why", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <PermissionGate allowed={false} reason="Only admins and owners can revoke API keys.">
        <Button onClick={onClick}>Revoke</Button>
      </PermissionGate>,
    );
    const button = screen.getByRole("button", { name: "Revoke" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    const describedBy = button.getAttribute("aria-describedby");
    expect(describedBy && document.getElementById(describedBy)?.textContent).toBe(
      "Only admins and owners can revoke API keys.",
    );
    await user.tab();
    expect(document.activeElement).toBe(button);
    expect((await screen.findByRole("tooltip")).textContent).toContain("Only admins");
    await user.keyboard("{Enter}");
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("can hide the action entirely", () => {
    render(
      <PermissionGate allowed={false} mode="hide" reason="No.">
        <Button>Invite</Button>
      </PermissionGate>,
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});
