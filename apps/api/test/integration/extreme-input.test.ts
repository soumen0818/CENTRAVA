// No input may cause an internal error. Generated from the published contract: every parameter of every
// route gets values at and beyond the edge of what it accepts, and every field of every body gets values
// of the wrong kind. Whatever is sent, the answer is a success or a refusal that says why, never a 5xx:
// a 500 means that the database or the code met something that validation should have stopped.
//
// A new route is covered as soon as it is in the contract.
import { readFileSync } from "node:fs";
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { ACCEPTED_TERMS_FIELD } from "@centrava/schemas";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";
import { AUTH_ENDPOINTS } from "../../src/auth/auth-endpoints.js";
import { createTestApp } from "../../src/test-support/app.js";
import { FakeChainReader } from "../../src/test-support/chain.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, TERMS } from "./support/dashboard.js";

interface Schema {
  pattern?: string;
  format?: string;
  type?: string;
  anyOf?: Schema[];
  properties?: Record<string, Schema>;
  $ref?: string;
}
interface Operation {
  parameters?: { name: string; in: string; schema: Schema; $ref?: string }[];
  requestBody?: { content: Record<string, { schema: Schema }> };
}
const contract = JSON.parse(
  readFileSync(new URL("../../../../packages/schemas/openapi.json", import.meta.url), "utf8"),
) as { paths: Record<string, Record<string, Operation>>; components: { schemas: Record<string, Schema> } };

const operations = Object.entries(contract.paths).flatMap(([path, methods]) =>
  Object.entries(methods)
    .filter(([method]) => method !== "parameters")
    .map(([method, operation]) => ({ method, path, operation })),
);

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let headers: Record<string, string>;
/** Objects that exist, by prefix: a body for them gets past "not found". */
const real = new Map<string, string>();

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  const outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({
      DATABASE_URL_APP: database.urls.app,
      DATABASE_URL_AUTH: database.urls.auth,
      APP_URL,
      TRUST_PROXY: "loopback",
      RATE_LIMIT_BURST: "1000000",
      RATE_LIMIT_PER_SECOND: "1000000",
    }),
    emailSender: outbox,
    chainReader: new FakeChainReader(),
    webhookResolver: async () => [{ address: "93.184.215.14", family: 4 }],
  });
  const dashboard = new Dashboard(app, outbox, admin);
  const owner = await dashboard.newUser();
  await dashboard.newOrganization(owner);
  headers = Dashboard.headers(owner);
  const create = async (path: string, body: object) => {
    const response = await request(app.getHttpServer()).post(path).set(headers).send(body);
    expect(response.status, path).toBe(201);
    return response.body.id as string;
  };
  real.set("cus", await create("/v1/customers", { external_ref: "someone" }));
  real.set("we", await create("/v1/webhook-endpoints", { url: "https://hooks.example.com/" }));
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

/** Percent-encoded already, so that broken encodings can be sent too. */
const HOSTILE = [
  "",
  "%00",
  "a%00b",
  "%ED%A0%80", // half of a surrogate pair
  "%",
  "%FF",
  "%27%3B--",
  "-1",
  "1e9",
  "NaN",
  "null",
  "undefined",
  "__proto__",
  "%F0%9F%92%B8",
  "9".repeat(400),
  "x".repeat(3_000),
];
const DATES = [
  "0000-01-01T00:00:00Z",
  "0000-01-01T00:00:00%2B23:59",
  "0001-01-01T00:00:00Z",
  "9999-12-31T23:59:59Z",
  "9999-12-31T23:59:59-23:59",
  "2026-12-31T23:59:59.99999999999999999999Z",
  "2026-02-30T00:00:00Z",
];
const NUMBERS = ["0", "1", "999", "2147483647", "2147483648", "9999999999"];

/** An ID of the right form that is no UUID version of ours, for every pattern that wants an ID. */
function idFor(schema: Schema): string | undefined {
  const pattern = schema.pattern ?? schema.anyOf?.find((option) => option.pattern !== undefined)?.pattern;
  const prefix = /^\^([a-z]+)_\[0-7\]/.exec(pattern ?? "")?.[1];
  return prefix === undefined ? undefined : toPublicId(prefix as "dep", newUuid() as Uuid);
}

function edgeValues(schema: Schema): string[] {
  const id = idFor(schema);
  if (id !== undefined) {
    const body = id.slice(id.indexOf("_") + 1);
    const prefix = id.slice(0, id.indexOf("_"));
    return [id, `${prefix}_${"7zzzzzzzzzzzzzzzzzzzzzzzzz"}`, `${prefix}_${"0".repeat(26)}`, body, `${id}0`];
  }
  if (schema.format === "date-time") return DATES;
  if (schema.pattern?.startsWith("^[0-9]") === true) return NUMBERS;
  return [];
}

const pathOf = (path: string, operation: Operation) =>
  path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const parameter = operation.parameters?.find((p) => p.in === "path" && p.name === name);
    const id = idFor(parameter?.schema ?? {}) ?? "x";
    return real.get(id.slice(0, id.indexOf("_"))) ?? id;
  });

/** Sends everything, a few at a time, and returns what was answered with a 5xx. */
async function failures(calls: { method: string; url: string; body?: unknown }[]): Promise<string[]> {
  const failed: string[] = [];
  const agent = request.agent(app.getHttpServer());
  const queue = [...calls];
  const work = async () => {
    for (let call = queue.shift(); call !== undefined; call = queue.shift()) {
      const test = agent[call.method as "get"](call.url).set(headers).set("Idempotency-Key", `"${newUuid()}"`);
      const response = await (call.body === undefined
        ? test
        : test.set("content-type", "application/json").send(call.body as object));
      // 503 is a refusal of its own: a service this test does not run (the network) was needed.
      if (response.status >= 500 && response.status !== 503) {
        const body = call.body === undefined ? "" : ` ${JSON.stringify(call.body).slice(0, 120)}`;
        failed.push(`${response.status} ${call.method.toUpperCase()} ${call.url.slice(0, 160)}${body}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, work));
  return failed;
}

it("whatever a parameter holds, the answer is never an internal error", async () => {
  const calls = operations.flatMap(({ method, path, operation }) =>
    (operation.parameters ?? []).flatMap(({ name, in: place, schema }) => {
      if (place !== "path" && place !== "query") return [];
      const url = pathOf(path, operation);
      return [...edgeValues(schema), ...HOSTILE].flatMap((value) => {
        if (place === "path") {
          const target = path.replace(`{${name}}`, value).replace(/\{\w+\}/g, "x");
          return [{ method, url: target }];
        }
        const key = encodeURIComponent(name);
        const plain = { method, url: `${url}?${key}=${value}` };
        if (value !== "null" && value !== "%00") return [plain];
        // The parameter twice, and as an object: how it is read does not depend on the value.
        return [
          plain,
          { method, url: `${url}?${key}=${value}&${key}=${value}` },
          { method, url: `${url}?${key}%5Bx%5D%5B%5D=${value}` },
        ];
      });
    }),
  );
  expect(calls.length).toBeGreaterThan(1_500);
  expect(await failures(calls)).toEqual([]);
}, 180_000);

const resolve = (schema: Schema | undefined): Schema =>
  schema?.$ref === undefined
    ? (schema ?? {})
    : resolve(contract.components.schemas[schema.$ref.split("/").at(-1) ?? ""]);

const deep = (depth: number): unknown => (depth === 0 ? 1 : { a: deep(depth - 1) });
const BODY_VALUES: unknown[] = [
  null,
  true,
  0,
  -1,
  1.5,
  Number.MAX_VALUE,
  "",
  " ",
  "\u0000",
  "a\u0000b",
  "\ud800",
  "\u202egpj.exe",
  "💸".repeat(300),
  "x".repeat(20_000),
  [],
  [null],
  [[]],
  Array.from({ length: 1_000 }, () => "x"),
  {},
  { "\u0000": "\u0000" },
  { a: "\ud800" },
  { length: 1e9 },
  JSON.parse('{"__proto__": {"admin": true}, "constructor": 1}'),
  deep(500),
];
/** The dates again, as a body holds them, alone and as the range that a body can ask for. */
const DATE_VALUES = DATES.map(decodeURIComponent).flatMap((date): unknown[] => [
  date,
  { gte: date },
  { gte: date, lt: date },
]);
DATE_VALUES.push({ gte: "0000-01-01T00:00:00Z", lt: "9999-12-31T23:59:59-23:59" });
/** Bodies that are accepted, so that a wrong value in one field meets everything behind validation. */
const VALID: Record<string, () => Record<string, unknown>> = {
  "patch /v1/organization": () => ({ name: "Still an organization" }),
  "post /v1/invitations": () => ({ email: `${newUuid()}@example.test`, role: "viewer" }),
  "post /v1/customers": () => ({ external_ref: newUuid(), display_name: "Somebody", metadata: { a: "b" } }),
  "post /v1/webhook-endpoints": () => ({ url: `https://hooks.example.com/${newUuid()}` }),
  "post /v1/api-keys": () => ({ name: "A key", permissions: ["customers:read"] }),
};

it("whatever a body holds, the answer is never an internal error", async () => {
  const calls = operations.flatMap(({ method, path, operation }) => {
    const schema = resolve(operation.requestBody?.content["application/json"]?.schema);
    if (operation.requestBody === undefined) return [];
    const url = pathOf(path, operation);
    const valid = VALID[`${method} ${path}`] ?? (() => ({}));
    const fields = Object.keys(schema.properties ?? {});
    expect(fields.length, `${method} ${path} has fields`).toBeGreaterThan(0);
    return [
      ...BODY_VALUES.filter((value) => typeof value === "object" && value !== null).map((body) => ({
        method,
        url,
        body,
      })),
      ...[...fields, "unknown", "\u0000"].flatMap((field) =>
        [...BODY_VALUES, ...DATE_VALUES].map((value) => ({ method, url, body: { ...valid(), [field]: value } })),
      ),
    ];
  });
  expect(calls.length).toBeGreaterThan(500);
  expect(await failures(calls)).toEqual([]);
}, 180_000);

it("whatever a header holds, the answer is never an internal error", async () => {
  const values = [
    "",
    " ",
    "\u00ff",
    '"',
    '""',
    "x".repeat(4_000),
    "org_",
    "org_zzzzzzzzzzzzzzzzzzzzzzzzzz",
    "mainnet,testnet",
  ];
  const names = [
    "Idempotency-Key",
    "Centrava-Environment",
    "Centrava-Organization",
    "Centrava-Request-Id",
    "Authorization",
    "Cookie",
    "Origin",
    "Content-Type",
    "Accept",
    "X-Forwarded-For",
    "User-Agent",
  ];
  const failed: string[] = [];
  for (const name of names) {
    for (const value of values) {
      const response = await request(app.getHttpServer())
        .post("/v1/customers")
        .set({ ...headers, [name]: value })
        .send(JSON.stringify({ external_ref: newUuid() }));
      if (response.status >= 500) failed.push(`${response.status} ${name}: ${value.slice(0, 40)}`);
    }
  }
  expect(failed).toEqual([]);
}, 180_000);

/** What the sign-in endpoints read (Better Auth's own protocol, not in our contract). */
const AUTH_BODIES: Record<string, string[]> = {
  "/sign-up/email": ["email", "password", "name", "callbackURL", ACCEPTED_TERMS_FIELD],
  "/send-verification-email": ["email", "callbackURL"],
  "/sign-in/email": ["email", "password", "callbackURL", "rememberMe"],
  "/request-password-reset": ["email", "redirectTo"],
  "/reset-password": ["token", "newPassword"],
  "/change-password": ["currentPassword", "newPassword"],
  "/update-user": ["name"],
  "/revoke-session": ["token"],
  "/two-factor/enable": ["password", "issuer"],
  "/two-factor/disable": ["password"],
  "/two-factor/get-totp-uri": ["password"],
  "/two-factor/verify-totp": ["code"],
  "/two-factor/verify-backup-code": ["code"],
  "/two-factor/generate-backup-codes": ["password"],
  "/organization/create": ["name", "slug", "userId", "keepCurrentActiveOrganization"],
  "/organization/check-slug": ["slug"],
  "/organization/set-active": ["organizationId", "organizationSlug"],
  "/organization/accept-invitation": ["invitationId"],
  "/organization/reject-invitation": ["invitationId"],
};
/** These end the session that the others need, and read nothing. */
const NOT_SENT = ["/sign-out", "/revoke-sessions", "/revoke-other-sessions"];
const AUTH_QUERIES: Record<string, string[]> = {
  "/verify-email": ["token", "callbackURL"],
  "/reset-password": ["callbackURL"],
  "/get-session": ["disableRefresh", "disableCookieCache"],
  "/organization/get-full-organization": ["organizationId", "organizationSlug", "membersLimit"],
  "/organization/get-active-member-role": ["userId", "organizationId", "organizationSlug"],
  "/organization/list-user-invitations": ["email"],
  "/organization/get-invitation": ["id"],
};

it("whatever a sign-in endpoint gets, the answer is never an internal error", async () => {
  // Better Auth counts per address; behind a trusted proxy, each request here has its own.
  let address = 0;
  const visitor = () => `10.${(address >> 16) & 255}.${(address >> 8) & 255}.${address++ & 255}`;
  const accepted: Record<string, unknown> = {
    email: "somebody@example.test",
    password: "a long enough password",
    newPassword: "a long enough password",
    currentPassword: "a long enough password",
    name: "Somebody",
    slug: `s-${newUuid()}`,
    ...TERMS,
  };
  const values = [
    ...[null, 1e300, "", "\u0000", "a\u0000b", "\ud800", "x".repeat(20_000), [null], { $ne: 1 }],
    ...["not-a-uuid", newUuid(), "//evil.example", "javascript:alert(1)"],
  ];
  const failed: string[] = [];
  const send = async (test: request.Test, what: string) => {
    const response = await test.set(headers).set("x-forwarded-for", visitor());
    if (response.status >= 500 || response.status === 429) failed.push(`${response.status} ${what}`);
  };
  const jobs: (() => Promise<void>)[] = [];
  for (const { method, path } of AUTH_ENDPOINTS) {
    const name = typeof path === "string" ? path : "/reset-password";
    const url = `/v1/auth${typeof path === "string" ? path : "/reset-password/abc"}`;
    if (method === "GET") {
      for (const query of AUTH_QUERIES[name] ?? []) {
        for (const value of [...HOSTILE, "not-a-uuid", newUuid()]) {
          const target = `${url}?${query}=${value}`;
          jobs.push(() => send(request(app.getHttpServer()).get(target), `GET ${target.slice(0, 120)}`));
        }
      }
      continue;
    }
    const fields = AUTH_BODIES[name];
    expect(fields !== undefined || NOT_SENT.includes(name), `${name} has its fields listed here`).toBe(true);
    for (const field of fields ?? []) {
      for (const value of values) {
        const body = { ...accepted, [field]: value };
        const what = `POST ${url} ${field}=${JSON.stringify(value).slice(0, 60)}`;
        jobs.push(() => send(request(app.getHttpServer()).post(url).send(body), what));
      }
    }
  }
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let job = jobs.shift(); job !== undefined; job = jobs.shift()) await job();
    }),
  );
  expect(failed).toEqual([]);
}, 120_000);
