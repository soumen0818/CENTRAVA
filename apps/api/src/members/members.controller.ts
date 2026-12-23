// Members and invitations (P5-T12). The rules live in MembersService.
import { parsePublicId } from "@centrava/core";
import {
  cancelInvitation,
  createInvitation,
  getMember,
  listInvitations,
  listMembers,
  type RouteInput,
  type RouteOutput,
  removeMember,
  updateMember,
} from "@centrava/schemas";
import { Controller, Req } from "@nestjs/common";
import type { Request } from "express";
import { originOf } from "../audit/audit.service.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { Input, Route } from "../http/route.js";
import { MembersService } from "./members.service.js";

@Controller()
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Route(listMembers)
  list(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listMembers>,
  ): Promise<RouteOutput<typeof listMembers>> {
    return this.members.listMembers(principal, input.query);
  }

  @Route(getMember)
  get(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof getMember>,
  ): Promise<RouteOutput<typeof getMember>> {
    return this.members.getMember(principal, parsePublicId("mem", input.params.id));
  }

  @Route(updateMember)
  update(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof updateMember>,
    @Req() request: Request,
  ): Promise<RouteOutput<typeof updateMember>> {
    return this.members.changeRole(
      principal,
      parsePublicId("mem", input.params.id),
      input.body.role,
      originOf(request),
    );
  }

  @Route(removeMember)
  remove(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof removeMember>,
    @Req() request: Request,
  ): Promise<RouteOutput<typeof removeMember>> {
    return this.members.remove(principal, parsePublicId("mem", input.params.id), originOf(request));
  }

  @Route(createInvitation)
  invite(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof createInvitation>,
    @Req() request: Request,
  ): Promise<RouteOutput<typeof createInvitation>> {
    return this.members.invite(principal, input.body, originOf(request));
  }

  @Route(listInvitations)
  listInvitations(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof listInvitations>,
  ): Promise<RouteOutput<typeof listInvitations>> {
    return this.members.listInvitations(principal, input.query);
  }

  @Route(cancelInvitation)
  cancel(
    @CurrentPrincipal() principal: Principal,
    @Input() input: RouteInput<typeof cancelInvitation>,
    @Req() request: Request,
  ): Promise<RouteOutput<typeof cancelInvitation>> {
    return this.members.cancelInvitation(principal, parsePublicId("inv", input.params.id), originOf(request));
  }
}
