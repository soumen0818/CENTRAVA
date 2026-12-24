// Renders dashboard components as a signed-in member, against an API the test describes.
import { PERMISSIONS, ROLE_PERMISSIONS, type Role } from "@centrava/schemas";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { vi } from "vitest";
import { ShellProvider } from "../components/shell/shell-context";

export const id = (prefix: string, digit = "0") => `${prefix}_${digit.repeat(26)}`;
export const AT = "2026-12-15T10:21:05.000Z";
export const list = (data: unknown[], next: string | null = null) => ({
  object: "list",
  data,
  has_more: next !== null,
  next_cursor: next,
});
export const problem = (status: number, code: string, detail: string) =>
  Response.json({ code, detail, status, request_id: "req_test" }, { status });

export const INDEXER = {
  object: "indexer_status",
  network: "stellar:testnet",
  status: "ok",
  halt_reason: null,
  latest_ledger: 1_300,
  processed_ledger: 1_300,
  lag_ledgers: 0,
  pending_events: 0,
  updated_at: AT,
};

const ORG = { id: id("org"), slug: "acme", name: "Acme" };

export interface SentRequest {
  readonly method: string;
  /** Below `/api/v1`. */
  readonly path: string;
  readonly searchParams: URLSearchParams;
  readonly body: unknown;
}

/** A body, a Response, or a function that makes one. Keys: `/path` (any method) or `POST /path`. */
export type Routes = Record<string, unknown>;

/** An API that answers from `routes`; everything else is an empty list. Returns what was asked. */
export function serve(routes: Routes): SentRequest[] {
  const requests: SentRequest[] = [];
  const answers: Routes = { "/indexer/status": INDEXER, ...routes };
  // Node's Request needs absolute URLs; the page's relative ones resolve against the document.
  const RealRequest = globalThis.Request;
  if (!vi.isMockFunction(globalThis.fetch)) {
    vi.stubGlobal(
      "Request",
      class extends RealRequest {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
          super(typeof input === "string" ? new URL(input, "http://localhost:3000") : input, init);
        }
      },
    );
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: Request | string, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const path = url.pathname.replace("/api/v1", "");
      const text = await request.text();
      const sent = {
        method: request.method,
        path,
        searchParams: url.searchParams,
        body: text === "" ? undefined : JSON.parse(text),
      };
      requests.push(sent);
      const answer = answers[`${request.method} ${path}`] ?? answers[path] ?? list([]);
      const body = typeof answer === "function" ? answer(sent) : answer;
      return body instanceof Response ? body.clone() : Response.json(body);
    }),
  );
  return requests;
}

/** Renders as a member with this role and exactly its permissions. */
export function showAs(role: Role, page: ReactNode) {
  return show(page, [...ROLE_PERMISSIONS[role]], role);
}

export function show(page: ReactNode, permissions: readonly string[] = PERMISSIONS, role: Role = "owner") {
  return render(
    <ShellProvider
      organization={ORG}
      organizations={[ORG]}
      environment="testnet"
      mainnetEnabled={false}
      permissions={permissions}
      memberRole={role}
      user={{ email: "owner@example.test", name: "Owner" }}
    >
      {page}
    </ShellProvider>,
  );
}
