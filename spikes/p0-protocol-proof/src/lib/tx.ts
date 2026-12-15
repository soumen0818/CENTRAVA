// Build, sign, submit and confirm a transaction on testnet.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  BASE_FEE,
  type Keypair,
  type Memo,
  type rpc,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, STATE_FILE, server, toJson } from "./config.ts";

export interface SubmitResult {
  hash: string;
  ledger: number;
  status: string;
}

export interface SubmitOptions {
  memo?: Memo;
  /** true for Soroban ops (simulate + assemble footprint/auth/fees). */
  soroban?: boolean;
}

export async function submit(
  signer: Keypair,
  ops: xdr.Operation[],
  opts: SubmitOptions = {},
): Promise<SubmitResult & { response: rpc.Api.GetTransactionResponse }> {
  const source = await server.getAccount(signer.publicKey());
  const builder = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE });
  for (const op of ops) builder.addOperation(op);
  if (opts.memo) builder.addMemo(opts.memo);
  let tx = builder.setTimeout(60).build();
  if (opts.soroban) tx = await server.prepareTransaction(tx);
  tx.sign(signer);

  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new Error(`sendTransaction ERROR for ${sent.hash}: ${toJson(sent.errorResult ?? sent)}`);
  }
  const response = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (response.status !== "SUCCESS") {
    throw new Error(`transaction ${sent.hash} ended with status ${response.status}`);
  }
  return { hash: sent.hash, ledger: response.ledger, status: response.status, response };
}

/** Small key-value state shared between spike scripts (IDs, hashes). Public testnet data only. */
export type SpikeState = Record<string, unknown>;

export function readState(): SpikeState {
  return existsSync(STATE_FILE) ? (JSON.parse(readFileSync(STATE_FILE, "utf8")) as SpikeState) : {};
}

export function saveState(patch: SpikeState): SpikeState {
  const next = { ...readState(), ...patch };
  writeFileSync(STATE_FILE, `${toJson(next)}\n`);
  return next;
}

export function stateString(key: string): string {
  const v = readState()[key];
  if (typeof v !== "string") throw new Error(`state.${key} missing: run the earlier spike step first`);
  return v;
}
