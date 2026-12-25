import { describe, expect, it } from "vitest";
import { axisLabel, axisTicks, barHeight, barStarts, toBars } from "./deposit-chart";

const NOW = Date.parse("2026-12-25T10:34:00Z");

describe("bars", () => {
  it("covers whole UTC days or hours, the last one still running", () => {
    const days = barStarts("7d", NOW).map((start) => new Date(start).toISOString());
    expect(days).toHaveLength(7);
    expect([days[0], days[6]]).toEqual(["2026-12-19T00:00:00.000Z", "2026-12-25T00:00:00.000Z"]);
    expect(new Date(barStarts("24h", NOW)[0] as number).toISOString()).toBe("2026-12-24T11:00:00.000Z");
  });

  it("shows an interval without deposits as zero, and adds exactly", () => {
    const starts = barStarts("7d", NOW);
    const big = "9007199254740993";
    const bars = toBars(starts, [
      { interval_start: "2026-12-24T00:00:00.000Z", amount: big, count: 1 },
      { interval_start: "2026-12-24T00:00:00.000Z", amount: big, count: 2 },
    ]);
    expect(bars.map((bar) => bar.count)).toEqual([0, 0, 0, 0, 0, 3, 0]);
    expect(bars[5]?.amount).toBe(18_014_398_509_481_986n);
  });

  it("keeps the smallest deposit visible", () => {
    expect(barHeight(1n, 10n ** 18n)).toBe(1);
    expect(barHeight(0n, 100n)).toBe(0);
    expect(barHeight(50n, 100n)).toBe(50);
  });
});

describe("axis", () => {
  it.each([
    [0n, [0n]],
    [1n, [0n, 1n]],
    [600n, [0n, 200n, 400n, 600n]],
    [610n, [0n, 500n, 1000n]],
    [9_000n, [0n, 5_000n, 10_000n]],
  ])("%s ends at a round value that covers it", (max, ticks) => {
    expect(axisTicks(max)).toEqual(ticks);
  });

  it.each([
    [0n, "0"],
    [5_000_000n, "0.5"],
    [20_000_000_000n, "2,000"],
    [200_000_000_000n, "20K"],
    [5_000_000_000_000_000n, "500M"],
  ])("%s is labelled %s", (value, label) => {
    expect(axisLabel(value, 7)).toBe(label);
  });
});
