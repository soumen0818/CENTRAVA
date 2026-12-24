import { newUuid } from "@centrava/core";
import type { AuditLogRecord } from "@centrava/db";
import { describe, expect, it } from "vitest";
import { toAuditLogResponse } from "./audit-logs.controller.js";

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function entry(overrides: Partial<AuditLogRecord>): AuditLogRecord {
  return {
    id: newUuid(),
    environment: "testnet",
    actorType: "user",
    actorId: newUuid(),
    actorLabel: "owner@example.test",
    action: "destination.created",
    targetType: "destination",
    targetId: newUuid(),
    requestId: "req_1",
    ip: "203.0.113.7",
    userAgent: "test/1.0",
    metadata: {},
    createdAt: new Date("2026-12-24T00:00:00.000Z"),
    ...overrides,
  };
}

describe("toAuditLogResponse", () => {
  it("shows the actor and target with public IDs, never database IDs", () => {
    const response = toAuditLogResponse(entry({}));
    expect(response.id).toMatch(/^aud_/);
    expect(response.actor).toMatchObject({ type: "user", label: "owner@example.test" });
    expect(response.actor.id).toMatch(/^usr_/);
    expect(response.target).toMatchObject({ type: "destination" });
    expect(response.target?.id).toMatch(/^dst_/);
    expect(JSON.stringify(response)).not.toMatch(UUID_PATTERN);
  });

  it("uses key_ for API keys and null for the system", () => {
    expect(toAuditLogResponse(entry({ actorType: "api_key" })).actor.id).toMatch(/^key_/);
    expect(toAuditLogResponse(entry({ actorType: "system", actorId: null })).actor.id).toBeNull();
  });

  it("shows targets without a public ID by type only", () => {
    const response = toAuditLogResponse(entry({ action: "session.revoked", targetType: "session" }));
    expect(response.target).toEqual({ type: "session", id: null });
    expect(JSON.stringify(response)).not.toMatch(UUID_PATTERN);
  });

  it("drops a target of an unknown type instead of showing its database ID", () => {
    const response = toAuditLogResponse(entry({ targetType: "something_new" }));
    expect(response.target).toBeNull();
    expect(JSON.stringify(response)).not.toMatch(UUID_PATTERN);
  });

  it("has no target when the entry has none", () => {
    expect(toAuditLogResponse(entry({ targetType: null, targetId: null })).target).toBeNull();
  });
});
