// The one way the API writes audit entries (security-architecture.md §4): actor, organization,
// environment, action, target, request ID, client address, user agent and metadata. Metadata holds
// what changed, never secrets or full personal data. Entries are append-only (trigger + grants).
//
// - `record(tx, …)`: inside the transaction that makes the change, so both commit or neither does.
//   `@Audited` handlers get this automatically (see audited.ts).
// - `recordForUser(…)`: account-level actions done through Better Auth (2FA, sessions). They
//   belong to no single organization, so each of the user's organizations gets an entry (without
//   an environment: visible in both). Better Auth commits first, so this runs after the change.
import { newUuid } from "@centrava/core";
import { type AppDatabase, type AuthDatabase, insertAuditLog, loadUserForAudit, type Tx } from "@centrava/db";
import type { AuditAction, AuditTargetType } from "@centrava/schemas";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Request } from "express";
import type { Principal } from "../auth/principal.js";
import { AUTH_DATABASE } from "../auth/tokens.js";
import { APP_DATABASE } from "../database/database.module.js";

/** Where a request came from. */
export interface RequestOrigin {
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
}

export interface AuditTarget {
  /** One of the known target types, each shown with its public ID prefix (or none). */
  type: AuditTargetType;
  /** Database UUID. */
  id: string;
}

export interface AuditEntry {
  action: AuditAction;
  target?: AuditTarget | undefined;
  metadata?: Record<string, unknown> | undefined;
  /** Organization-wide actions have no environment (they show in both). Default: the caller's. */
  organizationWide?: boolean | undefined;
}

const MAX_USER_AGENT = 1024;

export function originOf(request: Request): RequestOrigin {
  return {
    requestId: typeof request.id === "string" ? request.id : null,
    ip: request.ip ?? null,
    userAgent: truncateUserAgent(request.headers["user-agent"]),
  };
}

export function truncateUserAgent(value: string | null | undefined): string | null {
  return value === undefined || value === null ? null : value.slice(0, MAX_USER_AGENT);
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger("Audit");

  constructor(
    @Inject(APP_DATABASE) private readonly database: AppDatabase,
    @Inject(AUTH_DATABASE) private readonly authDatabase: AuthDatabase,
  ) {}

  /** Writes an entry for the principal's action in `tx` (a tenant transaction for that principal). */
  async record(tx: Tx, principal: Principal, origin: RequestOrigin, entry: AuditEntry): Promise<void> {
    const actor = principal.actor;
    await insertAuditLog(tx, {
      id: newUuid(),
      orgId: principal.orgId,
      environment: entry.organizationWide === true ? null : principal.environment,
      actorType: actor.type,
      actorId: actor.type === "user" ? actor.userId : actor.apiKeyId,
      actorLabel: actor.label,
      action: entry.action,
      targetType: entry.target?.type ?? null,
      targetId: entry.target?.id ?? null,
      ...origin,
      metadata: entry.metadata ?? {},
    });
  }

  /**
   * A user's action in one organization, done through Better Auth (joining it by accepting an
   * invitation). Failures are logged, not thrown: Better Auth has already committed the change.
   */
  async recordForOrganization(
    orgId: string,
    userId: string,
    origin: RequestOrigin,
    entry: Omit<AuditEntry, "organizationWide">,
  ): Promise<void> {
    try {
      const user = await loadUserForAudit(this.authDatabase.drizzle, userId);
      await this.database.tenantTx({ orgId, environment: "testnet" }, (tx) =>
        insertAuditLog(tx, {
          id: newUuid(),
          orgId,
          environment: null,
          actorType: "user",
          actorId: userId,
          actorLabel: user?.email ?? userId,
          action: entry.action,
          targetType: entry.target?.type ?? null,
          targetId: entry.target?.id ?? null,
          ...origin,
          metadata: entry.metadata ?? {},
        }),
      );
    } catch (error) {
      this.logger.error({ err: error, action: entry.action, userId }, "audit entry could not be written");
    }
  }

  /**
   * An account-level action, in every organization the user belongs to. Failures are logged, not
   * thrown: the action itself has already been committed by Better Auth.
   */
  async recordForUser(userId: string, origin: RequestOrigin, entry: Omit<AuditEntry, "organizationWide">) {
    try {
      const user = await loadUserForAudit(this.authDatabase.drizzle, userId);
      // No organization yet: there is no tenant whose owners could read the entry.
      for (const orgId of user?.orgIds ?? []) {
        await this.database.tenantTx({ orgId, environment: "testnet" }, (tx) =>
          insertAuditLog(tx, {
            id: newUuid(),
            orgId,
            environment: null,
            actorType: "user",
            actorId: userId,
            // The email address, so the entry stays readable if the account is deleted later.
            actorLabel: user?.email ?? userId,
            action: entry.action,
            targetType: entry.target?.type ?? null,
            targetId: entry.target?.id ?? null,
            ...origin,
            metadata: entry.metadata ?? {},
          }),
        );
      }
    } catch (error) {
      this.logger.error({ err: error, action: entry.action, userId }, "audit entry could not be written");
    }
  }
}
