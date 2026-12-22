// Helpers for tests against a real local Stellar network (stellar/quickstart, `pnpm dev:infra` or the
// CI service). Everything here uses throwaway keys funded by the local friendbot: play money only.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  Asset,
  BASE_FEE,
  type Keypair,
  Operation,
  type rpc,
  type Transaction,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import { contractExecutableKind } from "../../src/assets/stellar-asset-contract.js";
import type { NetworkConfig } from "../../src/network.js";

const run = promisify(execFile);

export const LOCAL_RPC_URL = process.env["STELLAR_LOCAL_RPC_URL"] ?? "http://localhost:8000/rpc";

/**
 * Funds a new account with the local friendbot (same origin as the RPC). Right after the network
 * starts, the RPC can report healthy before friendbot answers, so this retries for about a minute.
 */
export async function fund(address: string): Promise<void> {
  const url = new URL("/friendbot", LOCAL_RPC_URL);
  url.searchParams.set("addr", address);
  let last = "";
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = (error as Error).message;
    }
    await new Promise((done) => setTimeout(done, 2_000));
  }
  throw new Error(`friendbot did not fund ${address}: ${last}`);
}

/** Simulates, signs, sends and waits for a transaction; returns its ledger. */
export async function submit(server: rpc.Server, tx: Transaction, signer: Keypair): Promise<number> {
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`transaction rejected: ${sent.errorResult?.toXdr("base64") ?? "?"}`);
  const result = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (result.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ended as ${result.status}`);
  return result.ledger;
}

/** A classic (non-Soroban) transaction: sent without simulation. */
export async function submitClassic(server: rpc.Server, tx: Transaction, signer: Keypair): Promise<number> {
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`transaction rejected: ${sent.errorResult?.toXdr("base64") ?? "?"}`);
  const result = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (result.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ended as ${result.status}`);
  return result.ledger;
}

export async function builder(server: rpc.Server, config: NetworkConfig, source: Keypair): Promise<TransactionBuilder> {
  const account = await server.getAccount(source.publicKey());
  return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: config.passphrase }).setTimeout(60);
}

/** Calls a contract function from `signer`'s account and waits for it. */
export async function invoke(
  server: rpc.Server,
  config: NetworkConfig,
  signer: Keypair,
  contract: string,
  fn: string,
  args: xdr.ScVal[],
): Promise<number> {
  const tx = (await builder(server, config, signer))
    .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
    .build();
  return submit(server, tx, signer);
}

/** A fresh network has no token contracts: deploy native XLM's SAC once (anyone may). */
export async function ensureNativeSac(server: rpc.Server, config: NetworkConfig, payer: Keypair): Promise<string> {
  const contractId = Asset.native().contractId(config.passphrase);
  if ((await contractExecutableKind(server, contractId)) === "not_found") {
    const tx = (await builder(server, config, payer))
      .addOperation(Operation.createStellarAssetContract({ asset: Asset.native() }))
      .build();
    await submit(server, tx, payer);
  }
  return contractId;
}

/**
 * stellar-cli with its own throwaway config directory, so tests never read or write the developer's
 * identities (~/.config/stellar).
 */
export async function isolatedStellarCli(): Promise<{
  runStellar: (args: readonly string[]) => Promise<string>;
  cleanup: () => Promise<void>;
}> {
  const configHome = await mkdtemp(join(tmpdir(), "centrava-chain-test-"));
  return {
    runStellar: async (args) => {
      try {
        const { stdout } = await run("stellar", [...args], {
          timeout: 300_000,
          maxBuffer: 16 * 1024 * 1024,
          env: { ...process.env, XDG_CONFIG_HOME: configHome },
        });
        return stdout;
      } catch (error) {
        const stderr = (error as { stderr?: string }).stderr?.trim().split("\n").slice(-3).join(" ") ?? "";
        throw new Error(stderr === "" ? (error as Error).message : stderr);
      }
    },
    cleanup: () => rm(configHome, { recursive: true, force: true }),
  };
}
