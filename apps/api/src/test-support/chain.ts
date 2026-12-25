// A stand-in for the Stellar network in API tests: contracts are whatever the test says they are.
import type { ContractExecutable, TestPayment, TestPaymentReceipt } from "@centrava/stellar";
import type { TestPayer } from "../customers/test-payer.js";
import type { ChainReader, ContractProbe } from "../destinations/chain-reader.js";
import { ApiError } from "../http/api-error.js";

export class FakeChainReader implements ChainReader {
  readonly networkId;
  latestLedger = 1000;
  /** When set, every probe fails as if no RPC answered. */
  unreachable = false;
  readonly probes: string[] = [];
  private readonly contracts = new Map<string, ContractExecutable>();

  constructor(networkId: ChainReader["networkId"] = "stellar:local") {
    this.networkId = networkId;
  }

  /** A deployed Wasm contract (a vault) at `address`. */
  deployVault(address: string, wasmHash = "ab".repeat(32)): void {
    this.contracts.set(address, { kind: "wasm", wasmHash });
  }

  /** A Stellar Asset Contract (a token) at `address`. */
  deployToken(address: string): void {
    this.contracts.set(address, { kind: "stellar_asset", wasmHash: null });
  }

  async readLatestLedger(): Promise<number | null> {
    return this.unreachable ? null : this.latestLedger;
  }

  async probeContract(contractId: string): Promise<ContractProbe> {
    this.probes.push(contractId);
    if (this.unreachable) {
      throw new ApiError("service_unavailable", "The Stellar network could not be reached. Retry in a moment.");
    }
    return {
      latestLedger: this.latestLedger,
      executable: this.contracts.get(contractId) ?? { kind: "not_found", wasmHash: null },
    };
  }
}

/** A stand-in for friendbot and the test payment. */
export class FakeTestPayer implements TestPayer {
  readonly payments: TestPayment[] = [];
  /** What the next payments wait for, or how they fail. */
  outcome: () => Promise<void> = async () => {};

  constructor(readonly assetContract: string) {}

  async pay(payment: TestPayment): Promise<TestPaymentReceipt> {
    this.payments.push(payment);
    await this.outcome();
    return { payer: `G${"A".repeat(55)}`, transactionHash: "ab".repeat(32), ledger: 1001 };
  }
}
