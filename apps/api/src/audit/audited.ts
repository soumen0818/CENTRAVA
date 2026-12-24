// `@Audited(…)` on a contract route: after the handler succeeds, an audit entry is written in the
// same transaction as the handler's own changes (the request runs in `sharedTenantTx`, which the
// handler's `tenantTx` calls join). If the entry cannot be written, the change is rolled back.
//
// For an entry that depends on what the handler found (for example "revoked" only the first
// time), call `AuditService.record` inside the handler's transaction instead.

import type { AuditAction } from "@centrava/schemas";
import { SetMetadata } from "@nestjs/common";
import type { AuditTarget } from "./audit.service.js";

export const AUDITED = "centrava:audited";

export interface AuditedOptions<Result = unknown> {
  action: AuditAction;
  /** The changed object, from the serialized response. */
  target: (result: Result) => AuditTarget;
  /** What changed. Never secrets (the response of some routes holds one). */
  metadata?: (result: Result) => Record<string, unknown>;
  organizationWide?: boolean;
}

export function Audited<Result>(options: AuditedOptions<Result>): MethodDecorator {
  return SetMetadata(AUDITED, options);
}
