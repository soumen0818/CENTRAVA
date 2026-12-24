import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { type ReactNode, useState } from "react";
import { describe, expect, it } from "vitest";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "./dialog.js";
import { Sheet, SheetContent, SheetTitle } from "./sheet.js";

type Controlled = { open: boolean; onOpenChange: (open: boolean) => void };

function OpenedByCode({ children }: { children: (state: Controlled) => ReactNode }) {
  const [open, onOpenChange] = useState(false);
  return (
    <>
      <button type="button" onClick={() => onOpenChange(true)}>
        Open
      </button>
      {children({ open, onOpenChange })}
    </>
  );
}

const cases: [string, (state: Controlled) => ReactNode][] = [
  [
    "a dialog",
    (state) => (
      <Dialog {...state}>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription>Text</DialogDescription>
          <input aria-label="Name" autoFocus />
        </DialogContent>
      </Dialog>
    ),
  ],
  [
    "a confirmation",
    (state) => (
      <AlertDialog {...state}>
        <AlertDialogContent>
          <AlertDialogTitle>Title</AlertDialogTitle>
          <AlertDialogDescription>Text</AlertDialogDescription>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
        </AlertDialogContent>
      </AlertDialog>
    ),
  ],
  [
    "a drawer",
    (state) => (
      <Sheet {...state}>
        <SheetContent aria-describedby={undefined}>
          <SheetTitle>Title</SheetTitle>
        </SheetContent>
      </Sheet>
    ),
  ],
];

describe("focus after closing", () => {
  it.each(cases)("goes back to the button that opened %s by code, every time", async (_name, dialog) => {
    const user = userEvent.setup();
    render(<OpenedByCode>{dialog}</OpenedByCode>);
    const button = screen.getByRole("button", { name: "Open" });
    button.focus();
    for (let round = 0; round < 2; round += 1) {
      await user.keyboard("{Enter}");
      expect(screen.getByText("Title")).toBeTruthy();
      await user.keyboard("{Escape}");
      expect(screen.queryByText("Title")).toBeNull();
      await expect.poll(() => document.activeElement).toBe(button);
    }
  });

  it("goes back to a trigger", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Title</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.keyboard("{Escape}");
    await expect.poll(() => document.activeElement).toBe(screen.getByRole("button", { name: "Open" }));
  });
});
