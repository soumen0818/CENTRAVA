// Who pays a test deposit (P9-T04, ADR-0021). The real one makes a throwaway account per payment;
// API tests pass a fake, so they need no network.
import {
  type NetworkConfig,
  networkConfig,
  type StellarNetwork,
  sendTestPayment,
  type TestPayment,
  type TestPaymentReceipt,
  testPaymentAssetContract,
} from "@centrava/stellar";
import type { ApiEnv } from "../config/env.js";

export interface TestPayer {
  /** The token contract it pays with: test XLM. */
  readonly assetContract: string;
  /** Throws `TestPaymentError`. */
  pay(payment: TestPayment): Promise<TestPaymentReceipt>;
}

export const TEST_PAYER = Symbol("centrava:test-payer");

export class FriendbotTestPayer implements TestPayer {
  readonly assetContract: string;

  constructor(private readonly config: NetworkConfig) {
    this.assetContract = testPaymentAssetContract(config);
  }

  static fromEnv(env: Pick<ApiEnv, "STELLAR_NETWORK" | "STELLAR_RPC_URLS">): FriendbotTestPayer {
    return new FriendbotTestPayer(
      networkConfig({ network: env.STELLAR_NETWORK as StellarNetwork, rpcUrls: env.STELLAR_RPC_URLS }),
    );
  }

  pay(payment: TestPayment): Promise<TestPaymentReceipt> {
    return sendTestPayment(this.config, payment);
  }
}
