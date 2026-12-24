import { describe, expect, it } from "vitest";
import { formatRelativeTime, formatUtc } from "./relative-time.js";

const now = new Date("2026-12-15T10:21:05Z");
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);

describe("formatRelativeTime", () => {
  it("speaks in the largest whole unit", () => {
    expect(formatRelativeTime(ago(3), now)).toBe("just now");
    expect(formatRelativeTime(ago(45), now)).toBe("45 sec. ago");
    expect(formatRelativeTime(ago(4 * 60 + 20), now)).toBe("4 min. ago");
    expect(formatRelativeTime(ago(3 * 3600), now)).toBe("3 hr. ago");
    expect(formatRelativeTime(ago(24 * 3600), now)).toBe("yesterday");
  });

  it("formats absolute time in UTC", () => {
    expect(formatUtc(now)).toBe("15 Dec 2026, 10:21:05 UTC");
  });
});
