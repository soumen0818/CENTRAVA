// Better Auth configuration (ADR-0009, security-architecture.md §1.1). Better Auth handles
// identity: accounts, passwords, email verification, sessions, 2FA and organizations with their
// members. Authorization (permissions, tenant scope, RLS) stays in our own code (P5-T03).
//
// Every option below that differs from Better Auth's default is deliberate; the reasons are in the
// comments and in the verification log (V59).
import { newUuid } from "@centrava/core";
import { type AuthDatabase, countOwnedOrganizations, schema } from "@centrava/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { createAccessControl } from "better-auth/plugins/access";
import { organization } from "better-auth/plugins/organization";
import { twoFactor } from "better-auth/plugins/two-factor";
import type { ApiEnv } from "../config/env.js";
import { type AuthAuditSink, auditDatabaseHooks } from "./auth-audit.js";
import { authLog } from "./auth-log.js";
import type { EmailOutbox } from "./email/email-outbox.js";
import { passwordResetEmail, verificationEmail } from "./email/templates.js";
import { invitationHooks } from "./invitation-hooks.js";
import { personNameRules } from "./name-rules.js";
import { oneTimeCodes } from "./one-time-codes.js";
import { checkNewOrganization } from "./organization-rules.js";
import { type PasswordBreachChecker, passwordRules } from "./password-breach.js";
import { hashPassword, verifyPassword } from "./password-hash.js";
import { createRateLimitStore } from "./rate-limit-store.js";
import { TERMS_FIELDS, termsAcceptance } from "./terms-acceptance.js";

export const AUTH_BASE_PATH = "/v1/auth";

/** Our route handler copies the real client address into this header (never the client's own). */
export const CLIENT_IP_HEADER = "x-centrava-client-ip";

const DAY = 24 * 60 * 60;

/** Members an organization may have. */
export const MAX_MEMBERS = 100;

/** Organizations one person may own. Accounts are free, so without a limit one person could use up the server. */
export const MAX_OWNED_ORGANIZATIONS = 5;

/**
 * What Better Auth's organization endpoints allow per role. Only owners and admins manage the
 * organization, its members and invitations (security-architecture.md §2.3: `org:write`,
 * `members:write`); our own permission guard covers everything else.
 */
const statements = {
  organization: ["update", "delete"],
  member: ["create", "update", "delete"],
  invitation: ["create", "cancel"],
} as const;
const accessControl = createAccessControl(statements);
const manage = {
  organization: ["update"],
  member: ["create", "update", "delete"],
  invitation: ["create", "cancel"],
} as const;
export const ORGANIZATION_ROLES = {
  owner: accessControl.newRole(manage),
  admin: accessControl.newRole(manage),
  developer: accessControl.newRole({}),
  operator: accessControl.newRole({}),
  viewer: accessControl.newRole({}),
};

export interface AuthDependencies {
  env: ApiEnv;
  /** Drizzle on the centrava_auth pool. */
  database: AuthDatabase["drizzle"];
  email: EmailOutbox;
  /** Records 2FA changes and session revocations (security-architecture.md §4). */
  audit: AuthAuditSink;
  /** Undefined: no breached-password check (`PASSWORD_BREACH_CHECK=off`). */
  passwordBreachChecker?: PasswordBreachChecker | undefined;
}

export function createAuth({ env, database, email, audit, passwordBreachChecker }: AuthDependencies) {
  return betterAuth({
    appName: "Centrava",
    baseURL: env.BETTER_AUTH_URL,
    basePath: AUTH_BASE_PATH,
    secret: env.BETTER_AUTH_SECRET,
    // The dashboard (same-origin proxy) is the only browser origin allowed to use the session
    // cookie, and the only place callback and redirect URLs may point to.
    trustedOrigins: [env.APP_URL],
    telemetry: { enabled: false },
    logger: authLog,
    // Unexpected errors go to our exception filter: logged once, without the values of a failed query
    // (Better Auth would print them to the console), and answered with a request ID.
    onAPIError: { throw: true },
    database: drizzleAdapter(database, {
      provider: "pg",
      transaction: true,
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
        organization: schema.organizations,
        member: schema.members,
        invitation: schema.invitations,
        twoFactor: schema.twoFactors,
      },
    }),
    user: { additionalFields: TERMS_FIELDS },
    emailAndPassword: {
      enabled: true,
      // No session (and no organization) before the email address is verified.
      requireEmailVerification: true,
      autoSignIn: false,
      // ASVS 4 V2.1.1–2.1.2: at least 12 characters, long passphrases allowed.
      minPasswordLength: 12,
      maxPasswordLength: 128,
      password: { hash: hashPassword, verify: verifyPassword },
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      sendResetPassword: async ({ user, url }) => {
        email.send("password_reset", passwordResetEmail(user.email, url));
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, url }) => {
        email.send("verification", verificationEmail(user.email, url));
      },
    },
    session: {
      // 7 days idle (refreshed at most once a day while used); migration 0016 caps every session
      // at 30 days after it was created.
      expiresIn: 7 * DAY,
      updateAge: DAY,
      // "Fresh" for Better Auth's own sensitive endpoints; our fresh-auth rule (10 minutes) for
      // keys, roles and mainnet is enforced by our endpoints.
      freshAge: 10 * 60,
    },
    // Run after Better Auth's transaction commits: an entry is written only for a change that happened.
    databaseHooks: auditDatabaseHooks(audit, CLIENT_IP_HEADER),
    // Better Auth's stricter built-in rules still apply to sign-in, sign-up and email sending.
    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
      // Read on every dashboard page. An office shares one address, so 100 would stop a busy team. They
      // answer only to a session's 256-bit token, which no number of tries can guess.
      customRules: {
        "/get-session": { window: 60, max: 1_000 },
        "/organization/list": { window: 60, max: 1_000 },
      },
      customStorage: createRateLimitStore(),
    },
    advanced: {
      cookiePrefix: "centrava",
      useSecureCookies: env.BETTER_AUTH_URL.startsWith("https://"),
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      database: {
        // UUIDv7 like every other table (ADR-0017).
        generateId: () => newUuid(),
      },
    },
    plugins: [
      organization({
        ac: accessControl,
        roles: ORGANIZATION_ROLES,
        creatorRole: "owner",
        allowUserToCreateOrganization: (user) => user.emailVerified === true,
        // True when the limit is reached. Being a member of other people's organizations does not count.
        organizationLimit: async (user) =>
          (await countOwnedOrganizations(database, user.id)) >= MAX_OWNED_ORGANIZATIONS,
        // Ledger and evidence rows reference the organization: it is never deleted.
        disableOrganizationDeletion: true,
        requireEmailVerificationOnInvitation: true,
        // Checked when an invitation is accepted (Better Auth's default, stated on purpose).
        membershipLimit: MAX_MEMBERS,
        // Invitations are created by our API (src/members); accepting goes through Better Auth.
        organizationHooks: {
          ...invitationHooks(database, audit, CLIENT_IP_HEADER),
          beforeCreateOrganization: checkNewOrganization,
        },
      }),
      twoFactor({
        issuer: env.STELLAR_NETWORK === "mainnet" ? "Centrava" : "Centrava (testnet)",
        // Better Auth's default stores backup codes in plain text.
        backupCodeOptions: { storeBackupCodes: "encrypted" },
        accountLockout: { enabled: true, maxFailedAttempts: 5, durationSeconds: 15 * 60 },
      }),
      personNameRules(),
      termsAcceptance(),
      oneTimeCodes(database, env.BETTER_AUTH_SECRET),
      passwordRules(passwordBreachChecker),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
