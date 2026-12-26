import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { breachCount, HIBP_RANGE_URL, HibpPasswordChecker, isPredictable } from "./password-breach.js";

const PASSWORD = "correct horse battery staple";
const SHA1 = createHash("sha1").update(PASSWORD).digest("hex").toUpperCase();
const PREFIX = SHA1.slice(0, 5);
const SUFFIX = SHA1.slice(5);

function fakeFetch(respond: () => Response | Promise<Response>) {
  return vi.fn<typeof fetch>(async () => respond());
}

describe("breachCount", () => {
  it("finds the suffix in any case, ignores other lines and padding", () => {
    const body = `0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n${SUFFIX.toLowerCase()}:42\r\nFFFF0000000000000000000000000000000:0`;
    expect(breachCount(body, SUFFIX)).toBe(42);
    expect(breachCount("0018A45C4D1DEF81644B54AB7F969B88D65:3", SUFFIX)).toBe(0);
    // Padding entries carry count 0: not breached.
    expect(breachCount(`${SUFFIX}:0`, SUFFIX)).toBe(0);
  });

  it("refuses a malformed count", () => {
    expect(() => breachCount(`${SUFFIX}:many`, SUFFIX)).toThrow(/malformed/);
  });
});

describe("isPredictable", () => {
  it.each(["Centrava2026!", "centravacentrava", "soumen.das-1234", "StellarCentrava1"])("refuses %s", (password) => {
    expect(isPredictable(password, ["soumen", "Soumen Das"])).toBe(true);
  });
  it.each(["correct horse battery staple", "my centrava login for monday", "zR8-qkLw92mPx"])(
    "allows %s",
    (password) => {
      expect(isPredictable(password, ["soumen", undefined, "Al"])).toBe(false);
    },
  );
});

describe("HibpPasswordChecker", () => {
  it("sends only the first five hash characters, with padding requested", async () => {
    const fetchFn = fakeFetch(() => new Response("0018A45C4D1DEF81644B54AB7F969B88D65:1"));
    expect(await new HibpPasswordChecker(fetchFn).check(PASSWORD)).toBe("not_found");
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe(`${HIBP_RANGE_URL}${PREFIX}`);
    expect(String(url)).not.toContain(SUFFIX);
    expect(JSON.stringify(init)).not.toContain(PASSWORD);
    expect(new Headers(init?.headers).get("Add-Padding")).toBe("true");
  });

  it("reports a breached password", async () => {
    const fetchFn = fakeFetch(() => new Response(`${SUFFIX}:3861493`));
    expect(await new HibpPasswordChecker(fetchFn).check(PASSWORD)).toBe("breached");
  });

  it("is 'unknown' (password accepted) when HIBP fails, answers badly or is too slow", async () => {
    const failing = [
      fakeFetch(() => Promise.reject(new TypeError("fetch failed"))),
      fakeFetch(() => new Response("busy", { status: 503 })),
      fakeFetch(() => new Response(`${SUFFIX}:lots`)),
    ];
    for (const fetchFn of failing) expect(await new HibpPasswordChecker(fetchFn).check(PASSWORD)).toBe("unknown");

    const hanging = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const started = Date.now();
    expect(await new HibpPasswordChecker(hanging, 50).check(PASSWORD)).toBe("unknown");
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
