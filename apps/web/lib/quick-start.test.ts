import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { CREATE_CUSTOMER_COMMAND, connectCommands, createAddressCommand, WHOAMI_COMMAND } from "./quick-start";

/** What the shell would really pass to curl. */
function argumentsOf(command: string): string[] {
  const script = `curl() { printf '%s\\0' "$@"; }\n${command}`;
  const env = { CENTRAVA_API_URL: "https://api.example.test", CENTRAVA_API_KEY: "sample" };
  return execFileSync("bash", ["-c", script], { env: { ...process.env, ...env }, encoding: "utf8" })
    .split("\0")
    .slice(0, -1);
}

it("commands reach the shell as one request each", () => {
  expect(argumentsOf(WHOAMI_COMMAND)).toEqual([
    "https://api.example.test/v1/whoami",
    "-H",
    "Authorization: Bearer sample",
  ]);
  const customer = argumentsOf(CREATE_CUSTOMER_COMMAND);
  expect(JSON.parse(customer.at(-1) as string)).toEqual({ external_ref: "user_42" });
  const address = argumentsOf(createAddressCommand("cus_1", "dst_1"));
  expect(address).toContain("Idempotency-Key: first-address-cus_1");
  expect(JSON.parse(address.at(-1) as string)).toEqual({ customer: "cus_1", destination: "dst_1" });
});

it("never puts the key itself in a command", () => {
  expect(connectCommands("https://api.example.test")).toMatch(
    /\nread -rs CENTRAVA_API_KEY && export CENTRAVA_API_KEY$/,
  );
  expect(connectCommands(null)).toContain("YOUR-CENTRAVA-API");
});
