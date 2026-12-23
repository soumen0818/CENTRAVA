import { describe, expect, it } from "vitest";
import { invitationEmail } from "./email/templates.js";
import { inviterMayGrant } from "./invitation-hooks.js";

describe("inviterMayGrant", () => {
  it("lets owners grant every role and admins every role but owner", () => {
    for (const role of ["owner", "admin", "developer", "operator", "viewer"]) {
      expect(inviterMayGrant("owner", role)).toBe(true);
      expect(inviterMayGrant("admin", role)).toBe(role !== "owner");
    }
  });

  it("refuses inviters who left, lost the right to manage members, or hold an unknown role", () => {
    for (const inviter of [undefined, "developer", "operator", "viewer", "superuser"]) {
      expect(inviterMayGrant(inviter, "viewer")).toBe(false);
    }
  });
});

describe("invitationEmail", () => {
  it("keeps line breaks of a user-chosen organization name out of the subject, and escapes HTML", () => {
    const message = invitationEmail("erin@example.com", {
      organizationName: "Acme\r\nBcc: victim@example.com <b>",
      inviterEmail: "dana@example.com",
      role: "viewer",
      url: "https://app.example.test/invitations/inv_1",
      expiresInDays: 7,
    });
    expect(message.subject).toBe("[Centrava testnet] You are invited to join Acme Bcc: victim@example.com <b>");
    expect(message.subject).not.toMatch(/[\r\n]/);
    expect(message.html).toContain("&lt;b&gt;");
    expect(message.text).toContain("https://app.example.test/invitations/inv_1");
    expect(message.text).toContain("Never use it with real funds.");
  });
});
