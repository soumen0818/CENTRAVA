// Registering destinations and managing their asset allow-lists (P5-T08, PRD FR-DST). Each change
// is written together with its audit entry, in one tenant transaction.
import { newUuid, parsePublicId, toPublicId, type Uuid } from "@centrava/core";
import {
  type AppDatabase,
  allowDestinationAsset,
  countDestinations,
  currentNetworkEpoch,
  type DestinationRecord,
  disallowDestinationAsset,
  findAsset,
  findDestination,
  insertDestination,
  listDestinations,
  lockDestinationCreation,
  requestDestinationCatchUpReplay,
  type Tx,
  updateDestination,
} from "@centrava/db";
import {
  type allowDestinationAsset as allowRoute,
  type createDestination,
  DEFAULT_PAGE_SIZE,
  type listDestinations as listRoute,
  MAX_DESTINATIONS,
  type RouteInput,
  type RouteOutput,
  type updateDestination as updateRoute,
} from "@centrava/schemas";
import { addressKind } from "@centrava/stellar";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { AuditService, type RequestOrigin } from "../audit/audit.service.js";
import type { Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { ApiError } from "../http/api-error.js";
import { CHAIN_READER, type ChainReader, networkOf } from "./chain-reader.js";

type DestinationResponse = RouteOutput<typeof createDestination>;

export function toDestinationResponse(destination: DestinationRecord): DestinationResponse {
  return {
    id: toPublicId("dst", destination.id as Uuid),
    object: "destination",
    environment: destination.environment,
    network: destination.network,
    kind: destination.kind,
    address: destination.address,
    label: destination.label,
    status: destination.status,
    watch_from_ledger: destination.watchFromLedger,
    allowed_assets: destination.allowedAssets.map((asset) => ({
      id: toPublicId("ast", asset.id as Uuid),
      symbol: asset.displaySymbol,
      contract_id: asset.contractId,
      decimals: asset.decimals,
    })),
    created_at: destination.createdAt.toISOString(),
  };
}

function actorId(principal: Principal): string {
  return principal.actor.type === "user" ? principal.actor.userId : principal.actor.apiKeyId;
}

const notFound = () => new ApiError("resource_not_found", "No destination with this ID.");

@Injectable()
export class DestinationsService {
  private readonly logger = new Logger("Destinations");

  constructor(
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
    @Inject(CHAIN_READER) private readonly chain: ChainReader,
    private readonly audit: AuditService,
  ) {}

  async create(
    principal: Principal,
    body: RouteInput<typeof createDestination>["body"],
    origin: RequestOrigin,
  ): Promise<DestinationResponse> {
    const network = networkOf(this.chain, principal.environment);
    if (addressKind(body.address) !== "contract") {
      throw new ApiError("validation_failed", "The address is not a valid contract address.", {
        errors: [{ field: "body.address", code: "invalid_value", message: "checksum does not match" }],
      });
    }

    // On the network first: the latest ledger (from here on, payments count), then the contract.
    const probe = await this.chain.probeContract(body.address);
    switch (probe.executable.kind) {
      case "wasm":
        break;
      case "not_found":
        throw new ApiError(
          "destination_not_found_on_chain",
          `No contract exists at this address on ${network}. Deploy the vault first, then register it.`,
        );
      case "stellar_asset":
        throw new ApiError(
          "destination_unsupported",
          "This address is a token contract (a Stellar Asset Contract), not a vault. Register the vault that receives the deposits.",
        );
      case "external_ref":
        throw new ApiError(
          "destination_unsupported",
          "Contracts whose code is an external reference are not supported.",
        );
    }

    const id = newUuid();
    const destination = await this.database.tenantTx(principal, async (tx) => {
      await lockDestinationCreation(tx, principal.orgId, principal.environment);
      if ((await countDestinations(tx)) >= MAX_DESTINATIONS) {
        throw new ApiError(
          "destination_limit_reached",
          `This environment already has ${MAX_DESTINATIONS} destinations (archived ones count: they are still watched).`,
        );
      }
      const networkEpoch = await currentNetworkEpoch(tx, network);
      const stored = await insertDestination(tx, {
        id,
        orgId: principal.orgId,
        environment: principal.environment,
        network,
        networkEpoch,
        kind: "vault_contract",
        address: body.address,
        label: body.label,
        createdBy: actorId(principal),
        watchFromLedger: probe.latestLedger,
      });
      if (stored === undefined) {
        throw new ApiError(
          "destination_already_registered",
          "This address is already registered as a destination on this network.",
        );
      }
      await this.audit.record(tx, principal, origin, {
        action: "destination.created",
        target: { type: "destination", id },
        metadata: {
          address: stored.address,
          network,
          network_epoch: networkEpoch,
          label: stored.label,
          watch_from_ledger: probe.latestLedger,
          wasm_hash: probe.executable.wasmHash,
        },
      });
      return stored;
    });

    // Only once the destination is committed can no event be processed without it (O15).
    await this.database.afterCommit(() => this.requestCatchUp(principal, destination, origin));
    return toDestinationResponse(destination);
  }

  /**
   * Events naming the new destination that were stored and processed before it existed were booked
   * for the other side only. If there are any, an audited replay of its first ledgers books them
   * (migration 0019). The destination is already registered, so a failure here is logged, not
   * returned: an operator can still replay the range (`pnpm db:replay`).
   */
  private async requestCatchUp(principal: Principal, destination: DestinationRecord, origin: RequestOrigin) {
    try {
      await this.database.tenantTx(principal, async (tx) => {
        const replay = await requestDestinationCatchUpReplay(tx, {
          destinationId: destination.id,
          replayId: newUuid(),
          requestedBy: actorId(principal),
        });
        if (replay === undefined) return;
        await this.audit.record(tx, principal, origin, {
          action: "indexer.replay_requested",
          target: { type: "replay_request", id: replay.id },
          metadata: {
            reason: "catch-up after registration",
            destination: toPublicId("dst", destination.id as Uuid),
            network: destination.network,
            network_epoch: destination.networkEpoch,
            ledger_from: replay.ledgerFrom,
            ledger_to: replay.ledgerTo,
          },
        });
        this.logger.log(
          { destinationId: destination.id, ledgerFrom: replay.ledgerFrom, ledgerTo: replay.ledgerTo },
          "catch-up replay requested for a new destination",
        );
      });
    } catch (error) {
      this.logger.error(
        { err: error, destinationId: destination.id },
        "catch-up replay could not be requested; replay the destination's first ledgers by hand",
      );
    }
  }

  async list(
    principal: Principal,
    query: RouteInput<typeof listRoute>["query"],
  ): Promise<RouteOutput<typeof listRoute>> {
    const startingAfter = query.starting_after === undefined ? undefined : parsePublicId("dst", query.starting_after);
    const page = await this.database.tenantTx(principal, (tx) =>
      listDestinations(tx, { limit: query.limit ?? DEFAULT_PAGE_SIZE, startingAfter }),
    );
    const data = page.destinations.map(toDestinationResponse);
    return {
      object: "list",
      data,
      has_more: page.hasMore,
      next_cursor: page.hasMore ? (data.at(-1)?.id ?? null) : null,
    };
  }

  async get(principal: Principal, id: string): Promise<DestinationResponse> {
    const destination = await this.database.tenantTx(principal, (tx) => findDestination(tx, id));
    if (destination === undefined) throw notFound();
    return toDestinationResponse(destination);
  }

  async update(
    principal: Principal,
    id: string,
    body: RouteInput<typeof updateRoute>["body"],
    origin: RequestOrigin,
  ): Promise<DestinationResponse> {
    return this.database.tenantTx(principal, async (tx) => {
      const before = await this.lockChangeable(tx, id);
      const label = body.label !== undefined && body.label !== before.label ? body.label : undefined;
      const status = body.status !== undefined && body.status !== before.status ? body.status : undefined;
      if (label === undefined && status === undefined) return toDestinationResponse(before);

      await updateDestination(tx, id, { label, status });
      const changes: Record<string, { from: string; to: string }> = {};
      if (label !== undefined) changes["label"] = { from: before.label, to: label };
      if (status !== undefined) changes["status"] = { from: before.status, to: status };
      await this.audit.record(tx, principal, origin, {
        action: status === "archived" ? "destination.archived" : "destination.updated",
        target: { type: "destination", id },
        metadata: { changes },
      });
      return toDestinationResponse({ ...before, label: label ?? before.label, status: status ?? before.status });
    });
  }

  async allowAsset(
    principal: Principal,
    params: RouteInput<typeof allowRoute>["params"],
    origin: RequestOrigin,
  ): Promise<DestinationResponse> {
    const id = parsePublicId("dst", params.id);
    const assetId = parsePublicId("ast", params.asset);
    return this.database.tenantTx(principal, async (tx) => {
      const destination = await this.lockChangeable(tx, id);
      const asset = await findAsset(tx, assetId);
      if (asset === undefined) throw new ApiError("resource_not_found", "No asset with this ID.");
      if (asset.network !== destination.network || asset.networkEpoch !== destination.networkEpoch) {
        throw new ApiError(
          "asset_not_allowed",
          `This asset is not on ${destination.network}, the destination's network.`,
        );
      }
      if (!asset.verified) {
        throw new ApiError(
          "asset_not_allowed",
          "Only verified assets (Stellar Asset Contracts that match their asset) can be allowed.",
        );
      }
      const changed = await allowDestinationAsset(tx, {
        orgId: principal.orgId,
        environment: principal.environment,
        destinationId: id,
        assetId,
        network: destination.network,
        networkEpoch: destination.networkEpoch,
        addedBy: actorId(principal),
      });
      if (changed) {
        await this.audit.record(tx, principal, origin, {
          action: "destination.asset_allowed",
          target: { type: "destination", id },
          metadata: {
            asset: toPublicId("ast", assetId as Uuid),
            symbol: asset.displaySymbol,
            contract_id: asset.contractId,
          },
        });
      }
      return this.reload(tx, id);
    });
  }

  async disallowAsset(
    principal: Principal,
    params: RouteInput<typeof allowRoute>["params"],
    origin: RequestOrigin,
  ): Promise<DestinationResponse> {
    const id = parsePublicId("dst", params.id);
    const assetId = parsePublicId("ast", params.asset);
    return this.database.tenantTx(principal, async (tx) => {
      await this.lockChangeable(tx, id);
      if (await disallowDestinationAsset(tx, id, assetId)) {
        const asset = await findAsset(tx, assetId);
        await this.audit.record(tx, principal, origin, {
          action: "destination.asset_disallowed",
          target: { type: "destination", id },
          metadata: {
            asset: toPublicId("ast", assetId as Uuid),
            symbol: asset?.displaySymbol ?? null,
            contract_id: asset?.contractId ?? null,
          },
        });
      }
      return this.reload(tx, id);
    });
  }

  /** The destination, locked for this transaction; archived ones cannot change. */
  private async lockChangeable(tx: Tx, id: string): Promise<DestinationRecord> {
    const destination = await findDestination(tx, id, { lock: true });
    if (destination === undefined) throw notFound();
    if (destination.status === "archived") {
      throw new ApiError("destination_archived", "This destination is archived and can no longer be changed.");
    }
    return destination;
  }

  private async reload(tx: Tx, id: string): Promise<DestinationResponse> {
    const destination = await findDestination(tx, id);
    if (destination === undefined) throw notFound();
    return toDestinationResponse(destination);
  }
}
