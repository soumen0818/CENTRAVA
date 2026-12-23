import type { AppDatabase } from "@centrava/db";
import { ROLE_PERMISSIONS } from "@centrava/schemas";
import { describe, expect, it, vi } from "vitest";
import type { AuditService } from "../audit/audit.service.js";
import type { Principal } from "../auth/principal.js";
import { testApiEnv } from "../test-support/env.js";
import { ApiKeysService, FRESH_AUTHENTICATION_MS, toApiKeyResponse } from "./api-keys.service.js";

const body = { name: "Backend", permissions: ["org:read" as const] };

function member(authenticatedAgoMs: number): Principal {
  return {
    orgId: "01890000-0000-7000-8000-000000000001",
    environment: "testnet",
    permissions: ROLE_PERMISSIONS.owner,
    actor: {
      type: "user",
      userId: "01890000-0000-7000-8000-000000000002",
      sessionId: "01890000-0000-7000-8000-000000000003",
      role: "owner",
      label: "owner@example.test",
      authenticatedAt: new Date(Date.now() - authenticatedAgoMs),
      twoFactorEnabled: false,
    },
  };
}

function service() {
  const tenantTx = vi.fn(async () => {
    throw new Error("database reached");
  });
  return {
    tenantTx,
    keys: new ApiKeysService(testApiEnv(), { tenantTx } as unknown as AppDatabase, {} as AuditService),
  };
}

describe("ApiKeysService.create", () => {
  it("needs a sign-in from the last 10 minutes, and checks it before touching the database", async () => {
    const { keys, tenantTx } = service();
    await expect(keys.create(member(FRESH_AUTHENTICATION_MS + 1_000), body)).rejects.toMatchObject({
      code: "reauthentication_required",
    });
    expect(tenantTx).not.toHaveBeenCalled();
    // Within the window the request goes on to the database.
    await expect(keys.create(member(FRESH_AUTHENTICATION_MS - 60_000), body)).rejects.toThrow("database reached");
  });

  it("refuses an API key as the caller", async () => {
    const { keys } = service();
    const principal: Principal = {
      ...member(0),
      actor: { type: "api_key", apiKeyId: "01890000-0000-7000-8000-000000000004", label: "ck_test_AbCd1234" },
    };
    await expect(keys.create(principal, body)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(keys.list(principal, {})).rejects.toMatchObject({ code: "permission_denied" });
  });
});

describe("toApiKeyResponse", () => {
  const base = {
    id: "01890000-0000-7000-8000-000000000005",
    environment: "testnet" as const,
    name: "k",
    prefix: "ck_test_AbCd1234",
    last4: "wxyz",
    permissions: ["org:read"],
    createdBy: "01890000-0000-7000-8000-000000000002",
    createdAt: new Date("2026-12-01T00:00:00Z"),
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
  };

  it("derives the status: revoked wins over expired", () => {
    const now = new Date("2026-12-23T00:00:00Z");
    expect(toApiKeyResponse(base, now).status).toBe("active");
    expect(toApiKeyResponse({ ...base, expiresAt: new Date("2026-12-22T00:00:00Z") }, now).status).toBe("expired");
    expect(
      toApiKeyResponse(
        { ...base, expiresAt: new Date("2026-12-22T00:00:00Z"), revokedAt: new Date("2026-12-20T00:00:00Z") },
        now,
      ).status,
    ).toBe("revoked");
    expect(toApiKeyResponse(base, now)).not.toHaveProperty("secret");
  });
});
