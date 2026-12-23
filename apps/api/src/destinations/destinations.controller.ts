import { parsePublicId } from "@centrava/core";
import {
  allowDestinationAsset,
  createDestination,
  disallowDestinationAsset,
  getDestination,
  listDestinations,
  type RouteInput,
  type RouteOutput,
  updateDestination,
} from "@centrava/schemas";
import { Controller, Req } from "@nestjs/common";
import type { Request } from "express";
import { originOf } from "../audit/audit.service.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { Input, Route } from "../http/route.js";
import { DestinationsService } from "./destinations.service.js";

type Destination = RouteOutput<typeof getDestination>;

@Controller()
export class DestinationsController {
  constructor(private readonly destinations: DestinationsService) {}

  @Route(createDestination)
  create(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof createDestination>,
    @Req() request: Request,
  ): Promise<Destination> {
    return this.destinations.create(principal, input.body, originOf(request));
  }

  @Route(listDestinations)
  list(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listDestinations>,
  ): Promise<RouteOutput<typeof listDestinations>> {
    return this.destinations.list(principal, input.query);
  }

  @Route(getDestination)
  get(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof getDestination>,
  ): Promise<Destination> {
    return this.destinations.get(principal, parsePublicId("dst", input.params.id));
  }

  @Route(updateDestination)
  update(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof updateDestination>,
    @Req() request: Request,
  ): Promise<Destination> {
    return this.destinations.update(principal, parsePublicId("dst", input.params.id), input.body, originOf(request));
  }

  @Route(allowDestinationAsset)
  allowAsset(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof allowDestinationAsset>,
    @Req() request: Request,
  ): Promise<Destination> {
    return this.destinations.allowAsset(principal, input.params, originOf(request));
  }

  @Route(disallowDestinationAsset)
  disallowAsset(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof disallowDestinationAsset>,
    @Req() request: Request,
  ): Promise<Destination> {
    return this.destinations.disallowAsset(principal, input.params, originOf(request));
  }
}
