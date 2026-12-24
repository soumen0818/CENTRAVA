// The dashboard's server-side calls to the API, made while rendering a page. They forward only the
// browser's cookie header, so the API sees the same signed-in member the browser is.
import "server-only";
import { type AuthContext, createClient, getAuthContext, getOrganization, type Organization } from "@centrava/sdk/api";
import { cookies } from "next/headers";
import { cache } from "react";
import { apiUrl } from "./env";
import type { EnvironmentName } from "./navigation";

export interface SessionUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly twoFactorEnabled: boolean;
}

export interface MemberOrganization {
  /** Internal UUID (Better Auth's identifier). */
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

/** An error answer from the API, with its stable `code` (docs/api/errors.md). */
export class ApiProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiProblem";
  }
}

async function cookieHeader(): Promise<string> {
  return (await cookies())
    .getAll()
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
}

async function authGet<T>(path: string): Promise<T> {
  // Cookies first: reading them tells Next to render per request, never at build time.
  const cookie = await cookieHeader();
  const response = await fetch(`${apiUrl()}/v1/auth${path}`, {
    headers: { cookie, accept: "application/json" },
    cache: "no-store",
  });
  if (!response.ok)
    throw new ApiProblem(response.status, "auth_error", `GET /v1/auth${path} answered ${response.status}`);
  return (await response.json()) as T;
}

/** The signed-in user, or null when the cookie is missing, expired or revoked. One call per render. */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const session = await authGet<{ user?: Partial<SessionUser> } | null>("/get-session");
  const user = session?.user;
  if (!user?.id || !user.email) return null;
  return { id: user.id, email: user.email, name: user.name ?? "", twoFactorEnabled: user.twoFactorEnabled === true };
});

/** The organizations the signed-in user belongs to. */
export const listMemberOrganizations = cache(async (): Promise<MemberOrganization[]> => {
  const list = await authGet<MemberOrganization[]>("/organization/list");
  return list.map(({ id, name, slug }) => ({ id, name, slug }));
});

function apiClient(organization: string, environment: EnvironmentName, cookie: string) {
  return createClient({
    baseUrl: apiUrl(),
    headers: { cookie, "Centrava-Environment": environment, "Centrava-Organization": organization },
    cache: "no-store",
  });
}

async function unwrap<T>(result: Promise<{ data?: T | undefined; error?: unknown; response?: Response }>): Promise<T> {
  const { data, error, response } = await result;
  if (data !== undefined) return data;
  const status = response?.status ?? 502;
  const problem = (error ?? {}) as { code?: unknown; detail?: unknown };
  throw new ApiProblem(
    status,
    typeof problem.code === "string" ? problem.code : "unknown",
    typeof problem.detail === "string" ? problem.detail : `The API answered ${status}`,
  );
}

export interface ShellAccess {
  readonly context: AuthContext;
  readonly organization: Organization;
}

/** Who the member is in this organization and environment (`/v1/whoami` + `/v1/organization`). */
export async function loadShellAccess(organization: string, environment: EnvironmentName): Promise<ShellAccess> {
  const client = apiClient(organization, environment, await cookieHeader());
  const [context, org] = await Promise.all([unwrap(getAuthContext({ client })), unwrap(getOrganization({ client }))]);
  return { context, organization: org };
}
