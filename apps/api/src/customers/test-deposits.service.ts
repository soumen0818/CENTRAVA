// "Send test deposit" (P9-T04, ADR-0021): a real payment of play money to one of the caller's own
// addresses. It writes nothing here: the indexer finds the payment like any other, so what the
// person sees is the real path. That is also why it is not audited.
//
// The payment takes seconds, so it runs outside any database transaction.
import { toPublicId, type Uuid } from "@centrava/core";
import { type AppDatabase, findDepositAddress, findDestination } from "@centrava/db";
import type { RouteOutput, sendTestDeposit } from "@centrava/schemas";
import { TestPaymentError, type TestPaymentFailure } from "@centrava/stellar";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { CHAIN_READER, type ChainReader, networkOf } from "../destinations/chain-reader.js";
import { ApiError } from "../http/api-error.js";
import { TEST_PAYER, type TestPayer } from "./test-payer.js";

type TestDeposit = RouteOutput<typeof sendTestDeposit>;

/** 1 XLM. */
export const TEST_DEPOSIT_AMOUNT = 10_000_000n;
/** Payments under way in this process at once, so that one busy moment cannot use friendbot up. */
export const MAX_TEST_DEPOSITS_IN_PROGRESS = 5;
const RETRY_AFTER_SECONDS = 5;

const FAILURES: Partial<Record<TestPaymentFailure, string>> = {
  network_unavailable: "The Stellar network could not be reached, so nothing was sent. Try again in a moment.",
  faucet_unavailable:
    "Friendbot, the free faucet for test XLM, did not answer, so nothing was sent. Try again in a minute, or pay with your own test account.",
  payment_refused:
    "The Stellar network refused the test payment. If the test network was reset, deploy your vault again.",
};

@Injectable()
export class TestDepositsService {
  private readonly logger = new Logger("TestDeposits");
  /** Organizations with a payment under way. Per process, like the rate limits. */
  private readonly inProgress = new Set<string>();

  constructor(
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
    @Inject(CHAIN_READER) private readonly chain: ChainReader,
    @Inject(TEST_PAYER) private readonly payer: TestPayer,
  ) {}

  async send(principal: Principal, addressId: string): Promise<TestDeposit> {
    const { address, destination } = await this.database.tenantTx(principal, async (tx) => {
      const found = await findDepositAddress(tx, addressId);
      return { address: found, destination: found && (await findDestination(tx, found.destinationId)) };
    });
    if (address === undefined || destination === undefined) {
      throw new ApiError("resource_not_found", "No deposit address with this ID.");
    }
    const network = networkOf(this.chain, principal.environment);
    if (principal.environment !== "testnet" || network === "stellar:mainnet" || address.network !== network) {
      throw new ApiError("environment_disabled", "Test deposits exist on the test network only.");
    }
    // By contract, not by symbol: anyone can make a token that calls itself XLM.
    const asset = destination.allowedAssets.find((allowed) => allowed.contractId === this.payer.assetContract);
    if (asset === undefined) {
      throw new ApiError(
        "asset_not_allowed",
        "A test deposit is paid in XLM, and this destination does not accept XLM. Accept it first.",
      );
    }

    this.start(principal.orgId);
    try {
      const { payer, transactionHash, ledger } = await this.payer.pay({
        to: address.encodedAddress,
        amount: TEST_DEPOSIT_AMOUNT,
      });
      return {
        object: "test_deposit",
        deposit_address: toPublicId("addr", address.id as Uuid),
        network,
        asset: {
          id: toPublicId("ast", asset.id as Uuid),
          symbol: asset.displaySymbol,
          contract_id: asset.contractId,
          decimals: asset.decimals,
        },
        amount: TEST_DEPOSIT_AMOUNT.toString(),
        payer,
        transaction_hash: transactionHash,
        ledger,
      };
    } catch (error) {
      const detail = error instanceof TestPaymentError ? FAILURES[error.reason] : undefined;
      if (detail === undefined) throw error;
      this.logger.warn(
        { reason: (error as TestPaymentError).reason },
        `test deposit failed: ${(error as Error).message}`,
      );
      throw new ApiError("service_unavailable", detail);
    } finally {
      this.inProgress.delete(principal.orgId);
    }
  }

  private start(orgId: string): void {
    const own = this.inProgress.has(orgId);
    if (own || this.inProgress.size >= MAX_TEST_DEPOSITS_IN_PROGRESS) {
      throw new ApiError(
        "rate_limited",
        own
          ? "A test deposit for your organization is still being sent. Wait for it first."
          : "Too many test deposits are being sent right now. Try again in a few seconds.",
        { headers: { "Retry-After": String(RETRY_AFTER_SECONDS) } },
      );
    }
    this.inProgress.add(orgId);
  }
}
