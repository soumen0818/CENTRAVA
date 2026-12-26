// Stellar network settings shared by every process that talks to the chain.
import { z } from "zod";
import { flag, httpUrlList, isUnencrypted } from "./fields.js";

/** Official network passphrases. A mismatch means we are pointed at the wrong network. */
export const STELLAR_PASSPHRASES = {
  local: "Standalone Network ; February 2017",
  testnet: "Test SDF Network ; September 2015",
  mainnet: "Public Global Stellar Network ; September 2015",
} as const;

export type StellarNetwork = keyof typeof STELLAR_PASSPHRASES;

export const stellarEnvShape = {
  STELLAR_NETWORK: z.enum(["local", "testnet", "mainnet"], { error: 'must be "local", "testnet" or "mainnet"' }),
  STELLAR_RPC_URLS: httpUrlList(),
  STELLAR_NETWORK_PASSPHRASE: z.string({ error: "is required" }).min(1, { error: "is required" }),
  FEATURE_MAINNET: flag(false),
};

interface StellarEnv {
  NODE_ENV?: string | undefined;
  STELLAR_RPC_URLS: string[];
  STELLAR_NETWORK: StellarNetwork;
  STELLAR_NETWORK_PASSPHRASE: string;
  FEATURE_MAINNET: boolean;
}

/**
 * Cross-field rules: the passphrase must match the chosen network, and mainnet stays disabled
 * unless FEATURE_MAINNET=true (P12 readiness gate).
 */
export function checkStellarEnv(env: StellarEnv, ctx: z.RefinementCtx): void {
  if (env.STELLAR_NETWORK_PASSPHRASE !== STELLAR_PASSPHRASES[env.STELLAR_NETWORK]) {
    ctx.addIssue({
      code: "custom",
      path: ["STELLAR_NETWORK_PASSPHRASE"],
      message: `does not match the official passphrase for STELLAR_NETWORK=${env.STELLAR_NETWORK}`,
    });
  }
  // Whoever can change what the RPC says can invent deposits (threat model S5).
  if (env.NODE_ENV === "production" && env.STELLAR_RPC_URLS.some(isUnencrypted)) {
    ctx.addIssue({
      code: "custom",
      path: ["STELLAR_RPC_URLS"],
      message: "must use https:// in production (http:// only for this machine)",
    });
  }
  if (env.STELLAR_NETWORK === "mainnet" && !env.FEATURE_MAINNET) {
    ctx.addIssue({
      code: "custom",
      path: ["STELLAR_NETWORK"],
      message: "mainnet is disabled; it requires FEATURE_MAINNET=true and the mainnet readiness gate",
    });
  }
}
