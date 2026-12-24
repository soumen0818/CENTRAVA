import { parsePublicId } from "@centrava/core";
import {
  getWebhookDelivery,
  listWebhookDeliveries,
  type RouteInput,
  type RouteOutput,
  retryWebhookDelivery,
  retryWebhookEndpointDeliveries,
} from "@centrava/schemas";
import { Controller, Req } from "@nestjs/common";
import type { Request } from "express";
import { originOf } from "../audit/audit.service.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { Input, Route } from "../http/route.js";
import { WebhookDeliveriesService } from "./webhook-deliveries.service.js";

@Controller()
export class WebhookDeliveriesController {
  constructor(private readonly deliveries: WebhookDeliveriesService) {}

  @Route(listWebhookDeliveries)
  list(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listWebhookDeliveries>,
  ): Promise<RouteOutput<typeof listWebhookDeliveries>> {
    return this.deliveries.list(principal, input.query);
  }

  @Route(getWebhookDelivery)
  get(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof getWebhookDelivery>,
  ): Promise<RouteOutput<typeof getWebhookDelivery>> {
    return this.deliveries.get(principal, parsePublicId("wd", input.params.id));
  }

  @Route(retryWebhookDelivery)
  retry(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof retryWebhookDelivery>,
    @Req() request: Request,
  ): Promise<RouteOutput<typeof retryWebhookDelivery>> {
    return this.deliveries.retry(principal, parsePublicId("wd", input.params.id), originOf(request));
  }

  @Route(retryWebhookEndpointDeliveries)
  retryEndpoint(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof retryWebhookEndpointDeliveries>,
    @Req() request: Request,
  ): Promise<RouteOutput<typeof retryWebhookEndpointDeliveries>> {
    return this.deliveries.retryEndpoint(
      principal,
      parsePublicId("we", input.params.id),
      input.body,
      originOf(request),
    );
  }
}
