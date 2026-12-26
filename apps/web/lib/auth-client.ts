// Browser calls to Better Auth (`/v1/auth/...`) through the same-origin proxy. It follows its own
// protocol, not our problem documents, so its codes are translated to plain language here.
import { API_PROXY_PATH } from "./api-client";
import { ApiProblem } from "./api-problem";
import { DASHBOARD_PATH } from "./navigation";

export interface AuthResult {
  readonly ok: boolean;
  readonly status: number;
  readonly body: Record<string, unknown>;
}

export function authPost(path: string, body: Record<string, unknown>): Promise<AuthResult> {
  return send(path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
}

/** Reads from Better Auth, for queries: the answer, or an ApiProblem with its code. */
export async function authGet<T>(path: string): Promise<T> {
  const result = await send(path, { headers: { accept: "application/json" } });
  if (result.ok) return result.body as T;
  const { code } = result.body;
  throw new ApiProblem(result.status, typeof code === "string" ? code : "auth_error", authErrorMessage(result));
}

async function send(path: string, init: RequestInit): Promise<AuthResult> {
  try {
    const response = await fetch(`${API_PROXY_PATH}/v1/auth${path}`, init);
    const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: response.ok, status: response.status, body: json ?? {} };
  } catch {
    return { ok: false, status: 0, body: {} };
  }
}

const MESSAGES: Record<string, string> = {
  EMAIL_NOT_VERIFIED: "Verify your email address first. We sent you a new link.",
  INVALID_EMAIL_OR_PASSWORD: "The email or password is not right.",
  INVALID_PASSWORD: "The password is not right.",
  INVALID_EMAIL: "Enter a valid email address.",
  INVALID_CODE: "That code is not right. Try again.",
  CODE_ALREADY_USED: "This code was already used. Wait for the next one in your app.",
  INVALID_BACKUP_CODE: "That code is not right. Try again.",
  INVALID_TWO_FACTOR_COOKIE: "This sign-in took too long. Start again.",
  ACCOUNT_TEMPORARILY_LOCKED: "Too many wrong codes. Wait 15 minutes, then try again.",
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: "Too many wrong codes. Start signing in again.",
  INVALID_TOKEN: "This link has expired or was already used. Ask for a new one.",
  PASSWORD_TOO_SHORT: "Use at least 12 characters.",
  PASSWORD_TOO_LONG: "Use at most 128 characters.",
  ORGANIZATION_ALREADY_EXISTS: "This URL name is taken. Choose another one.",
  ORGANIZATION_SLUG_ALREADY_TAKEN: "This URL name is taken. Choose another one.",
  TERMS_NOT_ACCEPTED:
    "Accept the Terms of Service and the Privacy Policy. If you did, reload this page: they have changed.",
  INVITATION_NOT_FOUND: "This invitation has expired, was cancelled or was already used.",
};

/** What to tell the person. Better Auth's own wording is used only when nothing better is known. */
export function authErrorMessage({ status, body }: AuthResult): string {
  if (status === 0 || status >= 500) return "Centrava could not be reached. Try again in a moment.";
  const known = typeof body["code"] === "string" ? MESSAGES[body["code"]] : undefined;
  if (known !== undefined) return known;
  if (status === 429) return "Too many attempts. Wait a minute, then try again.";
  return typeof body["message"] === "string" && body["message"] !== ""
    ? body["message"]
    : "Something went wrong. Try again.";
}

/** Better Auth's limits (apps/api better-auth.ts); the API enforces them. */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

/** `/sign-up?next=…`, leaving out the default. */
export function withNext(path: string, next: string): string {
  return next === DASHBOARD_PATH ? path : `${path}?next=${encodeURIComponent(next)}`;
}

/** Where the link in a verification email lands: sign-in, which then continues to `next`. */
export function verifiedCallbackUrl(origin: string, next: string): string {
  const url = new URL("/sign-in", origin);
  url.searchParams.set("verified", "1");
  if (next !== DASHBOARD_PATH) url.searchParams.set("next", next);
  return url.toString();
}
