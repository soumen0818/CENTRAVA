// `GET /v1/indexer/status` (P5-T11): how far the indexer has read this environment's network. The
// network's latest ledger comes from the RPC, cached for a few seconds so that polling clients
// cannot multiply RPC calls; the indexer's position comes from `indexer_status()` (migration 0022).
import { type AppDatabase, type IndexerStatusRecord, readIndexerStatus } from "@centrava/db";
import { getIndexerStatus, INDEXER_MAX_LAG_LEDGERS, type RouteOutput } from "@centrava/schemas";
import { Controller, Inject } from "@nestjs/common";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { CHAIN_READER, type ChainReader, networkOf } from "../destinations/chain-reader.js";
import { Route } from "../http/route.js";

type IndexerStatus = RouteOutput<typeof getIndexerStatus>;

/** How long one RPC answer serves every request (a ledger closes about every 5 seconds). */
export const LATEST_LEDGER_CACHE_MS = 5_000;

const HALT_REASONS = { halted_gap: "gap", halted_reset: "reset", halted_error: "error" } as const;

/** The status a person reads, from the stream aggregate and the network's latest ledger. */
export function describeIndexer(
  network: IndexerStatus["network"],
  record: IndexerStatusRecord,
  latestLedger: number | null,
): IndexerStatus {
  const lag =
    latestLedger === null || record.cursorLedger === null ? null : Math.max(0, latestLedger - record.cursorLedger);
  let status: IndexerStatus["status"];
  let haltReason: IndexerStatus["halt_reason"] = null;
  if (record.status === null) status = "idle";
  else if (record.status in HALT_REASONS) {
    status = "halted";
    haltReason = HALT_REASONS[record.status as keyof typeof HALT_REASONS];
  } else if (record.status === "paused") status = "paused";
  else if (lag === null) status = "unknown";
  else status = lag > INDEXER_MAX_LAG_LEDGERS ? "behind" : "ok";
  return {
    object: "indexer_status",
    network,
    status,
    halt_reason: haltReason,
    latest_ledger: latestLedger,
    processed_ledger: record.cursorLedger,
    lag_ledgers: lag,
    pending_events: record.pendingEvents,
    updated_at: record.updatedAt?.toISOString() ?? null,
  };
}

@Controller()
export class IndexerStatusController {
  private cached: { at: number; ledger: Promise<number | null> } | undefined;

  constructor(
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
    @Inject(CHAIN_READER) private readonly chain: ChainReader,
  ) {}

  @Route(getIndexerStatus)
  async get(@CurrentPrincipal() principal: Principal): Promise<IndexerStatus> {
    const network = networkOf(this.chain, principal.environment);
    const [record, latestLedger] = await Promise.all([
      this.database.tenantTx(principal, (tx) => readIndexerStatus(tx, network)),
      this.latestLedger(),
    ]);
    return describeIndexer(network, record, latestLedger);
  }

  /** One RPC call per few seconds, shared by concurrent requests. */
  private latestLedger(): Promise<number | null> {
    const now = Date.now();
    if (this.cached === undefined || now - this.cached.at >= LATEST_LEDGER_CACHE_MS) {
      this.cached = { at: now, ledger: this.chain.readLatestLedger() };
    }
    return this.cached.ledger;
  }
}
