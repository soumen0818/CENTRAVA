import { expect, it } from "vitest";
import { clientKey } from "./client-key.js";

it("counts the addresses of one IPv6 network together, and every IPv4 address by itself", () => {
  const network = "2001:db8:0:7::/64";
  for (const ip of ["2001:db8:0:7::1", "2001:0DB8:0000:0007:ffff:1:2:3", "2001:db8:0:7:1::", "2001:db8:0:7::9%eth0"]) {
    expect(clientKey(ip)).toBe(network);
  }
  expect(clientKey("2001:db8:0:8::1")).not.toBe(network);
  expect(clientKey("2001:db8::7:0:0:0:1")).toBe("2001:db8:0:7::/64");
  expect(clientKey("::1")).toBe("0:0:0:0::/64");
  expect(clientKey("64:ff9b::1.2.3.4")).toBe("64:ff9b:0:0::/64");
  expect(clientKey("203.0.113.9")).toBe("203.0.113.9");
  expect(clientKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
  expect(clientKey(undefined)).toBe("unknown");
});
