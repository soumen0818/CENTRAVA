import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS } from "./audit-actions.js";

const DOC = new URL("../../../../docs/security/security-architecture.md", import.meta.url);

/** `| \`action\` | when | status |` rows of the table in §4. */
function documentedActions(): Record<string, string> {
  const section = readFileSync(DOC, "utf8").split("## 4. Audit logging")[1]?.split("\n## ")[0] ?? "";
  const rows = [...section.matchAll(/^\| `([^`]+)` \| [^|]+ \| ([^|]+?) \|$/gm)];
  return Object.fromEntries(rows.map((row) => [row[1] as string, (row[2] as string).trim()]));
}

describe("audit actions", () => {
  it("match the table in security-architecture.md §4, status included", () => {
    expect(documentedActions()).toEqual(AUDIT_ACTIONS);
  });

  it("are valid action names for the database (audit_logs_action_check)", () => {
    for (const action of Object.keys(AUDIT_ACTIONS)) {
      expect(action).toMatch(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
    }
  });
});
