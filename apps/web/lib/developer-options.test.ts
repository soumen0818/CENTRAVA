import { EVENT_TYPES as API_EVENT_TYPES, API_KEY_PERMISSIONS, API_KEY_PRESETS } from "@centrava/schemas";
import { describe, expect, it } from "vitest";
import { attemptResult, EVENT_TYPES, KEY_PERMISSIONS, KEY_PRESETS, presetLabel } from "./developer-options";

describe("developer options match the API contract", () => {
  it("event types and permissions", () => {
    expect(Object.keys(EVENT_TYPES).sort()).toEqual([...API_EVENT_TYPES].sort());
    expect(Object.keys(KEY_PERMISSIONS).sort()).toEqual([...API_KEY_PERMISSIONS].sort());
  });

  it("presets", () => {
    expect(Object.keys(KEY_PRESETS).sort()).toEqual(Object.keys(API_KEY_PRESETS).sort());
    for (const [name, permissions] of Object.entries(API_KEY_PRESETS)) {
      expect([...KEY_PRESETS[name as keyof typeof KEY_PRESETS].permissions].sort()).toEqual([...permissions].sort());
    }
  });
});

it("names a key's preset only when it matches exactly", () => {
  expect(presetLabel([...KEY_PRESETS.read_only.permissions].reverse())).toBe("Read only");
  expect(presetLabel(["org:read", "deposits:read"])).toBeNull();
});

it("explains attempts, including errors it does not know", () => {
  expect(attemptResult({ response_status: 500, error_code: null })).toBe("Answered 500");
  expect(attemptResult({ response_status: null, error_code: "timeout" })).toBe("No answer within 10 seconds");
  expect(attemptResult({ response_status: null, error_code: "new_code" })).toBe("new_code");
});
