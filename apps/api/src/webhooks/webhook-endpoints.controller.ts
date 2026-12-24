import { parsePublicId } from "@centrava/core";
import {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
  getWebhookEndpoint,
  listWebhookEndpoints,
  type RouteInput,
  type RouteOutput,
  rotateWebhookEndpointSecret,
  testWebhookEndpoint,
  updateWebhookEndpoint,
} from "@centrava/schemas";
import { Controller, Req } from "@nestjs/common";
import type { Request } from "express";
import { originOf } from "../audit/audit.service.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { Input, Route } from "../http/route.js";
import { WebhookEndpointsService } from "./webhook-endpoints.service.js";

type WebhookEndpoint = RouteOutput<typeof getWebhookEndpoint>;
type WebhookEndpointWithSecret = RouteOutput<typeof createWebhookEndpoint>;

@Controller()
export class WebhookEndpointsController {
  constructor(private readonly endpoints: WebhookEndpointsService) {}

  @Route(createWebhookEndpoint)
  create(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof createWebhookEndpoint>,
    @Req() request: Request,
  ): Promise<WebhookEndpointWithSecret> {
    return this.endpoints.create(principal, input.body, originOf(request));
  }

  @Route(listWebhookEndpoints)
  list(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listWebhookEndpoints>,
  ): Promise<RouteOutput<typeof listWebhookEndpoints>> {
    return this.endpoints.list(principal, input.query);
  }

  @Route(getWebhookEndpoint)
  get(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof getWebhookEndpoint>,
  ): Promise<WebhookEndpoint> {
    return this.endpoints.get(principal, parsePublicId("we", input.params.id));
  }

  @Route(updateWebhookEndpoint)
  update(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof updateWebhookEndpoint>,
    @Req() request: Request,
  ): Promise<WebhookEndpoint> {
    return this.endpoints.update(principal, parsePublicId("we", input.params.id), input.body, originOf(request));
  }

  @Route(deleteWebhookEndpoint)
  remove(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof deleteWebhookEndpoint>,
    @Req() request: Request,
  ): Promise<WebhookEndpoint> {
    return this.endpoints.remove(principal, parsePublicId("we", input.params.id), originOf(request));
  }

  @Route(rotateWebhookEndpointSecret)
  rotateSecret(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof rotateWebhookEndpointSecret>,
    @Req() request: Request,
  ): Promise<WebhookEndpointWithSecret> {
    return this.endpoints.rotateSecret(principal, parsePublicId("we", input.params.id), input.body, originOf(request));
  }

  @Route(testWebhookEndpoint)
  test(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof testWebhookEndpoint>,
  ): Promise<RouteOutput<typeof testWebhookEndpoint>> {
    return this.endpoints.test(principal, parsePublicId("we", input.params.id));
  }
}
