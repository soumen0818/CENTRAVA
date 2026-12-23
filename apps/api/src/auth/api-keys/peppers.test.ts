import { describe, expect, it } from "vitest";
import { ApiKeyPeppers } from "./peppers.js";

describe("ApiKeyPeppers", () => {
  it("uses V1 until V2 is configured, then hashes new keys with V2 and still knows V1", () => {
    const one = new ApiKeyPeppers({ API_KEY_PEPPER_V1: "pepper-one", API_KEY_PEPPER_V2: undefined });
    expect(one.current()).toEqual({ version: 1, pepper: "pepper-one" });
    expect(one.get(2)).toBeUndefined();
    const two = new ApiKeyPeppers({ API_KEY_PEPPER_V1: "pepper-one", API_KEY_PEPPER_V2: "pepper-two" });
    expect(two.current()).toEqual({ version: 2, pepper: "pepper-two" });
    expect(two.get(1)).toBe("pepper-one");
  });
});
