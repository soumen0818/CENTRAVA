// The caller's organization, its settings (P5-T12) and the asset catalogue of its network (P5-T08).

import { toPublicId, type Uuid } from "@centrava/core";
import { type AppDatabase, type AssetRecord, currentNetworkEpoch, listAssets, loadOrganization } from "@centrava/db";
import {
  getOrganization,
  listAssets as listAssetsRoute,
  type RouteInput,
  type RouteOutput,
  updateOrganization,
} from "@centrava/schemas";
import { Controller, Inject, Req } from "@nestjs/common";
import type { Request } from "express";
import { originOf } from "../audit/audit.service.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { APP_DATABASE } from "../database/database.module.js";
import { Input, Route } from "../http/route.js";
import { MembersService, toOrganizationResponse } from "../members/members.service.js";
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
    private readonly members: MembersService,
  ) {}

  @Route(getOrganization)
  async get(@CurrentPrincipal() principal: Principal): Promise<RouteOutput<typeof getOrganization>> {
    const organization = await this.database.tenantTx(principal, (tx) => loadOrganization(tx));
    // The access guard has just checked the membership or key: a missing row is a server fault.
    if (organization === undefined) throw new Error("the principal's organization row is not visible");
    return toOrganizationResponse(organization, principal);
  }

  @Route(updateOrganization)
  update(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof updateOrganization>,
    @Req() request: Request,
  ): Promise<RouteOutput<typeof updateOrganization>> {
    return this.members.updateOrganization(principal, input.body, originOf(request));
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
