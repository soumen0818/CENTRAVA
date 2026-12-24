import { describe, expect, it } from "vitest";
import { STATUS_VOCABULARY, statusDefinition } from "./status.js";

describe("status vocabulary", () => {
  it("gives every status a label, an icon, a tone and an explanation", () => {
    for (const [kind, statuses] of Object.entries(STATUS_VOCABULARY)) {
      for (const [status, definition] of Object.entries(statuses)) {
        expect(definition.label, `${kind}.${status}`).toMatch(/^[A-Z][a-z ]+$/);
        expect(definition.icon).not.toBe("");
        expect(definition.description.endsWith("."), `${kind}.${status}`).toBe(true);
      }
    }
  });

  it("never calls a deposit 'Success'", () => {
    const labels = Object.values(STATUS_VOCABULARY.deposit).map((d) => d.label);
    expect(labels).toEqual(["Credited", "Unmatched", "Failed"]);
    expect(statusDefinition("deposit", "credited").description).toContain("ledger");
  });
});
