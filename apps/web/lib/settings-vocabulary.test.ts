import { AUDIT_ACTIONS as API_AUDIT_ACTIONS, ROLES } from "@centrava/schemas";
import { describe, expect, it } from "vitest";
import { AUDIT_ACTION_OPTIONS, AUDIT_ACTIONS } from "./audit-actions";
import { readFilters, toApiFilters } from "./list-filters";
import { assignableRoles, ROLE_NAMES } from "./roles";
import { describeDevice } from "./user-agent";

describe("the settings pages match the API contract", () => {
  it("roles, and who may make owners", () => {
    expect(ROLE_NAMES).toEqual([...ROLES]);
    expect(assignableRoles("owner")).toContain("owner");
    expect(assignableRoles("admin")).not.toContain("owner");
  });

  it("audit actions, offering as filters only what is recorded today", () => {
    expect(Object.keys(AUDIT_ACTIONS).sort()).toEqual(Object.keys(API_AUDIT_ACTIONS).sort());
    const recorded = Object.entries(API_AUDIT_ACTIONS).filter(([, status]) => status === "recorded");
    expect(AUDIT_ACTION_OPTIONS.map(([action]) => action).sort()).toEqual(recorded.map(([action]) => action).sort());
  });
});

it("reads audit filters from the URL, and reports the ones that make no sense", () => {
  const user = `usr_${"0".repeat(26)}`;
  const read = (search: string) => readFilters(new URLSearchParams(search), ["action", "actor"]);
  expect(toApiFilters(read(`action=member.invited&actor=${user}`).values)).toEqual({
    action: "member.invited",
    actor: user,
  });
  expect(read(`actor=key_${"0".repeat(26)}`).invalid).toEqual([]);
  expect(read(`action=toString&actor=cus_${"0".repeat(26)}`).invalid).toEqual(["action", "actor"]);
});

it.each([
  [
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    "Chrome on Linux",
  ],
  [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
    "Edge on Windows",
  ],
  [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    "Safari on iPhone",
  ],
  ["Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0", "Firefox on Android"],
  ["curl/8.9.1", "Unknown device"],
  [null, "Unknown device"],
])("names the device of %s", (userAgent, name) => {
  expect(describeDevice(userAgent)).toBe(name);
});
