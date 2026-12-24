import { describe, expect, it } from "vitest";
import { cn } from "./cn.js";

describe("cn", () => {
  it("keeps a font size and a text colour together", () => {
    expect(cn("text-title", "text-primary")).toBe("text-title text-primary");
    expect(cn("text-caption text-secondary", "text-body")).toBe("text-secondary text-body");
  });

  it("lets later classes win within the same group", () => {
    expect(cn("text-primary", "text-secondary")).toBe("text-secondary");
    expect(cn("rounded-card", "rounded-control")).toBe("rounded-control");
    expect(cn("bg-surface", false, undefined, "bg-elevated")).toBe("bg-elevated");
  });
});
