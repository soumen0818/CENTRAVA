// Shared configuration for the P0 spike. TESTNET ONLY.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, Networks, rpc } from "@stellar/stellar-sdk";

export const NETWORK = "testnet";
export const NETWORK_PASSPHRASE = Networks.TESTNET;
export const RPC_URL = "https://soroban-testnet.stellar.org";
export const FRIENDBOT_URL = "https://friendbot.stellar.org";

if (NETWORK_PASSPHRASE !== "Test SDF Network ; September 2015") {
  throw new Error("Refusing to run: this spike is testnet-only.");
}

export const server = new rpc.Server(RPC_URL);

/**
 * Spike identities. Keys live in the stellar-cli config dir (~/.config/stellar),
 * outside the repository. They are testnet keys with no real value.
 */
export const IDENTITIES = {
  issuer: "centrava-p0-issuer", // issues the CTEST asset
  sender: "centrava-p0-sender", // plays "the customer" sending deposits
  admin: "centrava-p0-admin", // the business: owns the vault (non-custodial)
  attacker: "centrava-p0-attacker", // deploys the fake-token contract
} as const;

export type IdentityRole = keyof typeof IDENTITIES;

export function stellarCli(args: string[]): string {
  return execFileSync("stellar", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function publicKeyOf(role: IdentityRole): string {
  return stellarCli(["keys", "public-key", IDENTITIES[role]]);
}

/** Returns the keypair. Never print or log the secret. */
export function keypairOf(role: IdentityRole): Keypair {
  return Keypair.fromSecret(stellarCli(["keys", "secret", IDENTITIES[role]]));
}

const SPIKE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const FIXTURES_DIR = join(SPIKE_ROOT, "fixtures");
export const STATE_FILE = join(SPIKE_ROOT, "fixtures", "state.json");

/** JSON with bigint support (bigints become decimal strings, never JS numbers). */
export function toJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2);
}

export function writeFixture(name: string, data: unknown): string {
  const path = join(FIXTURES_DIR, `${name}.json`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${toJson(data)}\n`);
  return path;
}
