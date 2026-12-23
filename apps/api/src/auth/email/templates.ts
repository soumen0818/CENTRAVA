// Authentication emails. Plain and explicit: they say testnet, say what to do, and say what to do
// if the reader did not ask for it. Links come from Better Auth and point at this API.
import type { EmailMessage } from "./email-sender.js";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function render(
  to: string,
  subject: string,
  paragraphs: string[],
  link: { label: string; url: string },
  footer: string,
): EmailMessage {
  const text = [
    ...paragraphs,
    "",
    `${link.label}: ${link.url}`,
    "",
    footer,
    "",
    "Centrava (testnet). Never use it with real funds.",
  ].join("\n");
  const html = [
    ...paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`),
    `<p><a href="${escapeHtml(link.url)}">${escapeHtml(link.label)}</a></p>`,
    `<p style="color:#666">${escapeHtml(footer)}</p>`,
    `<p style="color:#666">Centrava (testnet). Never use it with real funds.</p>`,
  ].join("\n");
  return { to, subject: `[Centrava testnet] ${subject}`, text, html };
}

export function verificationEmail(to: string, url: string): EmailMessage {
  return render(
    to,
    "Verify your email address",
    [
      "Confirm that this email address belongs to you to finish creating your Centrava account.",
      "The link works for 1 hour.",
    ],
    { label: "Verify email address", url },
    "If you did not create a Centrava account, ignore this email.",
  );
}

export function passwordResetEmail(to: string, url: string): EmailMessage {
  return render(
    to,
    "Reset your password",
    [
      "Someone asked to reset the password of your Centrava account.",
      "The link works for 1 hour. After the reset, every session of your account is signed out.",
    ],
    { label: "Choose a new password", url },
    "If you did not ask for this, ignore this email: your password stays the same.",
  );
}

export interface InvitationEmailDetails {
  organizationName: string;
  inviterEmail: string;
  role: string;
  url: string;
  expiresInDays: number;
}

/** An invitation to an organization. Names come from users, so the template escapes them (render). */
export function invitationEmail(to: string, details: InvitationEmailDetails): EmailMessage {
  // Organization names are typed by users; line breaks must never reach the subject header.
  const organizationName = details.organizationName.replace(/\p{Cc}+/gu, " ").trim();
  return render(
    to,
    `You are invited to join ${organizationName}`,
    [
      `${details.inviterEmail} invited you to join the organization "${organizationName}" on Centrava as ${details.role}.`,
      `To accept, open the link and sign in, or create an account, with this email address (${to}). The invitation works for ${details.expiresInDays} days.`,
    ],
    { label: "Open the invitation", url: details.url },
    "If you do not know this person or organization, ignore this email: nothing happens unless you accept.",
  );
}
