import { DomainError } from "@centrava/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  allocateRoutingId,
  assertRoutingId,
  isRoutingId,
  type RandomSource,
  ROUTING_ID_MAX,
  ROUTING_ID_MIN,
  randomRoutingId,
} from "./routing-id.js";

/** A random source that hands out the given 8-byte blocks in order, then fails the test. */
function scripted(...blocks: number[][]): RandomSource & { calls: number } {
  const source = Object.assign(
    (bytes: Uint8Array<ArrayBuffer>) => {
      const block = blocks[source.calls++];
      if (block === undefined) throw new Error("scripted random source ran out");
      expect(bytes.length).toBe(8);
      bytes.set(block);
    },
    { calls: 0 },
  );
  return source;
}

const ZERO = [0, 0, 0, 0, 0, 0, 0, 0];
const ONE = [0, 0, 0, 0, 0, 0, 0, 1];
const ALL_ONES = [255, 255, 255, 255, 255, 255, 255, 255];
const TOP_BIT_ONLY = [128, 0, 0, 0, 0, 0, 0, 0]; // 2^63: becomes 0 once the top bit is cleared

function expectDomainError(fn: () => unknown, code: DomainError["code"], reason?: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe(code);
    if (reason !== undefined) expect((error as DomainError).details["reason"]).toBe(reason);
    return;
  }
  throw new Error("expected a DomainError");
}

describe("randomRoutingId with the real CSPRNG", () => {
  // 100,000 draws. Every threshold below is set so that a correct generator fails it about once in
  // a million runs or less, while a biased or truncated one fails it every time.
  const SAMPLES = 100_000;
  const ids = Array.from({ length: SAMPLES }, () => randomRoutingId());

  it("never returns 0 or anything above 2^63-1", () => {
    // One assertion over all draws (200,000 expect() calls were slow enough to time out under load).
    const outOfRange = ids.filter((id) => typeof id !== "bigint" || id < ROUTING_ID_MIN || id > ROUTING_ID_MAX);
    expect(outOfRange).toEqual([]);
  });

  it("never repeats (a repeat in 100,000 draws has probability about 5e-10)", () => {
    expect(new Set(ids).size).toBe(SAMPLES);
  });

  it("sets each of the 63 bits about half the time, and never bit 63", () => {
    // Per bit: binomial(n, 1/2), sd = sqrt(n)/2 ≈ 158. Allowed: 5.5 sd ≈ 870.
    const limit = 5.5 * (Math.sqrt(SAMPLES) / 2);
    for (let bit = 0n; bit < 64n; bit++) {
      const set = ids.filter((id) => (id >> bit) & 1n).length;
      if (bit === 63n) expect(set).toBe(0);
      else expect(Math.abs(set - SAMPLES / 2)).toBeLessThan(limit);
    }
  });

  it("spreads evenly over the whole range (chi-square over 64 buckets)", () => {
    // Bucket by the top 6 of the 63 bits, so each bucket is 1/64 of [0, 2^63). Chi-square with 63
    // degrees of freedom exceeds 132 with probability about 1e-6 (Wilson-Hilferty).
    const buckets = new Array<number>(64).fill(0);
    for (const id of ids) buckets[Number(id >> 57n)] = (buckets[Number(id >> 57n)] ?? 0) + 1;
    const expected = SAMPLES / 64;
    const chiSquare = buckets.reduce((sum, observed) => sum + (observed - expected) ** 2 / expected, 0);
    expect(chiSquare).toBeLessThan(132);
  });

  it("reaches the top of the range, not only small values", () => {
    expect(ids.some((id) => id > 2n ** 62n)).toBe(true);
    expect(ids.some((id) => id > 2n ** 53n)).toBe(true); // beyond what a JS number holds exactly
  });
});

describe("randomRoutingId edge cases (scripted random bytes)", () => {
  it("reads the 8 bytes big-endian and clears the top bit", () => {
    expect(randomRoutingId(scripted(ONE))).toBe(1n);
    expect(randomRoutingId(scripted(ALL_ONES))).toBe(ROUTING_ID_MAX);
    expect(randomRoutingId(scripted([0x80, 0, 0, 0, 0, 0, 0, 5]))).toBe(5n);
  });

  it("draws again on 0, including 2^63 which becomes 0 once masked", () => {
    const source = scripted(ZERO, TOP_BIT_ONLY, ONE);
    expect(randomRoutingId(source)).toBe(1n);
    expect(source.calls).toBe(3);
  });

  it("refuses a source that keeps returning zero, instead of looping forever", () => {
    expectDomainError(() => randomRoutingId(scripted(...Array.from({ length: 8 }, () => ZERO))), "invariant_violation");
  });

  it("refuses a source that never writes to the buffer", () => {
    expectDomainError(() => randomRoutingId(() => undefined), "invariant_violation");
  });

  it("stays in range for every possible 8 bytes", () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 8, maxLength: 8 }), (block) => {
        const raw = new DataView(block.buffer).getBigUint64(0, false) & ROUTING_ID_MAX;
        fc.pre(raw !== 0n);
        expect(randomRoutingId(scripted([...block]))).toBe(raw);
      }),
    );
  });
});

describe("isRoutingId and assertRoutingId", () => {
  it("accept exactly [1, 2^63-1]", () => {
    for (const id of [1n, 1001n, 2n ** 53n + 1n, ROUTING_ID_MAX]) {
      expect(isRoutingId(id)).toBe(true);
      expect(() => assertRoutingId(id)).not.toThrow();
    }
    for (const id of [0n, -1n, ROUTING_ID_MAX + 1n, 2n ** 64n - 1n]) {
      expect(isRoutingId(id)).toBe(false);
      expectDomainError(() => assertRoutingId(id), "validation_failed", "id_out_of_range");
    }
  });

  it("refuse JS numbers and strings, even through a cast", () => {
    for (const id of [1, 1001, "1001", null]) {
      expect(isRoutingId(id)).toBe(false);
      expectDomainError(() => assertRoutingId(id as unknown as bigint), "validation_failed", "id_not_bigint");
    }
  });

  it("match the deposit_addresses CHECK bounds exactly", () => {
    // deposit_addresses_routing_id_check: routing_id BETWEEN 1 AND 9223372036854775807
    expect(ROUTING_ID_MIN).toBe(1n);
    expect(ROUTING_ID_MAX.toString()).toBe("9223372036854775807");
  });
});

describe("allocateRoutingId", () => {
  it("returns the first ID that is free, with the attempt's value", async () => {
    const seen: bigint[] = [];
    const result = await allocateRoutingId(async (id) => {
      seen.push(id);
      return { taken: false, value: `row-${id}` };
    });
    expect(seen).toHaveLength(1);
    expect(result).toEqual({ routingId: seen[0], value: `row-${seen[0]}` });
    expect(isRoutingId(result.routingId)).toBe(true);
  });

  it("tries a new random ID after a collision", async () => {
    const seen: bigint[] = [];
    const result = await allocateRoutingId(
      async (id) => {
        seen.push(id);
        return seen.length < 3 ? { taken: true } : { taken: false, value: "ok" };
      },
      { random: scripted([0, 0, 0, 0, 0, 0, 0, 7], [0, 0, 0, 0, 0, 0, 0, 8], [0, 0, 0, 0, 0, 0, 0, 9]) },
    );
    expect(seen).toEqual([7n, 8n, 9n]);
    expect(result).toEqual({ routingId: 9n, value: "ok" });
  });

  it("gives up with a conflict after maxAttempts, never loops forever", async () => {
    let calls = 0;
    const alwaysTaken = async () => {
      calls++;
      return { taken: true } as const;
    };
    await expect(allocateRoutingId(alwaysTaken)).rejects.toMatchObject({
      code: "conflict",
      details: { reason: "routing_id_exhausted", attempts: 5 },
    });
    expect(calls).toBe(5);
    calls = 0;
    await expect(allocateRoutingId(alwaysTaken, { maxAttempts: 2 })).rejects.toMatchObject({ code: "conflict" });
    expect(calls).toBe(2);
  });

  it("refuses a nonsensical maxAttempts", async () => {
    for (const maxAttempts of [0, -1, 1.5, 101, Number.NaN]) {
      await expect(allocateRoutingId(async () => ({ taken: true }), { maxAttempts })).rejects.toMatchObject({
        code: "invariant_violation",
      });
    }
  });

  it("does not swallow errors from the attempt (only `taken` triggers a retry)", async () => {
    let calls = 0;
    const failing = async (): Promise<{ taken: true }> => {
      calls++;
      throw new Error("database down");
    };
    await expect(allocateRoutingId(failing)).rejects.toThrow("database down");
    expect(calls).toBe(1);
  });
});
