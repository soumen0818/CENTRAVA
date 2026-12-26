// Connects the processor loop to the real things: the Stellar decoder, the TX2 processor and the
// processor lease in @centrava/db, and the `chain_events` notifications from TX1.
import {
  advisoryLockKey,
  CHAIN_EVENTS_CHANNEL,
  currentNetworkEpoch,
  type EventDecoder,
  type NetworkId,
  NotificationListener,
  processPendingEvents,
  type ReplayRun,
  runPendingReplays,
  StreamLease,
  type SystemDatabase,
} from "@centrava/db";
import { addressTopic, CURRENT_DECODER_VERSION, decodeEvent } from "@centrava/stellar";
import { type ProcessorEvent, ProcessorLoop, type ProcessorLoopOptions } from "./processor-loop.js";

/** The versioned Stellar event decoder (P3-T05), as the TX2 processor expects it. */
export const stellarEventDecoder: EventDecoder = {
  version: CURRENT_DECODER_VERSION,
  decode: (raw) => decodeEvent(raw),
};

/** One processor per network, whatever the epoch, so two can never run side by side. */
export function processorLockName(network: NetworkId): string {
  return `processor:${network}`;
}

export interface DatabaseProcessorDeps {
  readonly database: SystemDatabase;
  readonly network: NetworkId;
  /** URL of the indexer role (centrava_system), for the lease and listener connections. */
  readonly databaseUrl: string;
  readonly onEvent: (event: ProcessorEvent) => void;
  /** New deposits were credited: when their ledger closed. */
  readonly onDeposits?: (ledgerClosedAt: Date) => void;
  /** Called for each replay request carried out (its events are processed next). */
  readonly onReplay?: (run: ReplayRun) => void;
  readonly overrides?: Partial<
    Pick<ProcessorLoopOptions, "pollIntervalMs" | "leaseRetryMs" | "retryBaseMs" | "retryMaxMs">
  >;
}

export function createDatabaseProcessor(deps: DatabaseProcessorDeps): ProcessorLoop {
  const { database, network, databaseUrl } = deps;
  const lockName = processorLockName(network);
  return new ProcessorLoop({
    acquire: (onLost) =>
      StreamLease.tryAcquireKey(lockName, advisoryLockKey(lockName), {
        url: databaseUrl,
        applicationName: "centrava-indexer-processor",
        onLost,
      }),
    process: async (signal) => {
      // Read every batch: after an operator moves the network to a new epoch, processing follows.
      const networkEpoch = await database.systemTx((tx) => currentNetworkEpoch(tx, network));
      const key = { network, networkEpoch };
      // Requested replays first: their events join the queue and are processed in chain order.
      for (const run of await runPendingReplays(database, key, addressTopic)) deps.onReplay?.(run);
      return processPendingEvents(database, key, stellarEventDecoder, {
        signal,
        ...(deps.onDeposits === undefined ? {} : { onDeposits: deps.onDeposits }),
      });
    },
    listen: (onNotify, onClosed) =>
      NotificationListener.connect({
        url: databaseUrl,
        applicationName: "centrava-indexer-listener",
        channel: CHAIN_EVENTS_CHANNEL,
        onNotify: () => onNotify(),
        onClosed,
      }),
    onEvent: deps.onEvent,
    ...deps.overrides,
  });
}
