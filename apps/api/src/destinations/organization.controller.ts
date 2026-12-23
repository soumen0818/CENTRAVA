// The caller's organization and the asset catalogue of its network (P5-T08).

import { toPublicId, type Uuid } from "@centrava/core";
import { type AppDatabase, type AssetRecord, currentNetworkEpoch, listAssets, loadOrganization } from "@centrava/db";
import { getOrganization, listAssets as listAssetsRoute, type RouteOutput } from "@centrava/schemas";
import { Controller, Inject } from "@nestjs/common";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { Route } from "../http/route.js";
import { CHAIN_READER, type ChainReader, networkOf } from "./chain-reader.js";

type AssetResponse = RouteOutput<typeof listAssetsRoute>["data"][number];

export function toAssetResponse(asset: AssetRecord): AssetResponse {
  return {
    id: toPublicId("ast", asset.id as Uuid),
    object: "asset",
    network: asset.network,
    kind: asset.kind,
    code: asset.code,
    issuer: asset.issuer,
    contract_id: asset.contractId,
    decimals: asset.decimals,
    symbol: asset.displaySymbol,
    name: asset.displayName,
    verified: asset.verified,
  };
}

@Controller()
export class OrganizationController {
  constructor(
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
    @Inject(CHAIN_READER) private readonly chain: ChainReader,
  ) {}

  @Route(getOrganization)
  async get(@CurrentPrincipal() principal: Principal): Promise<RouteOutput<typeof getOrganization>> {
    const organization = await this.database.tenantTx(principal, (tx) => loadOrganization(tx));
    // The access guard has just checked the membership or key: a missing row is a server fault.
    if (organization === undefined) throw new Error("the principal's organization row is not visible");
    return {
      id: toPublicId("org", organization.id as Uuid),
      object: "organization",
      name: organization.name,
      slug: organization.slug,
      environment: principal.environment,
      mainnet_enabled: organization.mainnetEnabled,
      require_two_factor: organization.require2fa,
      created_at: organization.createdAt.toISOString(),
    };
  }

  @Route(listAssetsRoute)
  async listAssets(@CurrentPrincipal() principal: Principal): Promise<RouteOutput<typeof listAssetsRoute>> {
    const network = networkOf(this.chain, principal.environment);
    const assets = await this.database.tenantTx(principal, async (tx) =>
      listAssets(tx, network, await currentNetworkEpoch(tx, network)),
    );
    return { object: "list", data: assets.map(toAssetResponse) };
  }
}
