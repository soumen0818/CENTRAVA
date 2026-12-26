// Starts everything the dashboard needs, as deployed: a throwaway PostgreSQL, a vault on the local
// Stellar network, and the built API, indexer, worker and dashboard as their own processes.
//
// Needs `pnpm dev:infra` (only its Stellar network is used), Docker, stellar-cli and the vault Wasm;
// `pnpm test:e2e` builds the rest. Every secret is random and gone afterwards. Play money only.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { openSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { STELLAR_PASSPHRASES } from "@centrava/core/env";
import { runMigrations, seedDemo } from "@centrava/db";
import { startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { API_METRICS_PORT, API_URL, DOCS_URL, INDEXER_URL, WEB_URL, WORKER_URL } from "./ports.js";

const run = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, "../../../..");
const RPC_URL = "http://localhost:8000/rpc";

const secret = () => randomBytes(32).toString("hex");
const portOf = (url: string) => new URL(url).port;

/**
 * One vault per test organization, because an address belongs to one organization only. The
 * operations tests may also withdraw from theirs (`e2e-admin` is its operator).
 */
async function deployVaults(
  stellarHome: string,
): Promise<{ onboarding: string; operations: string; funded: string; developers: string; shop: string }> {
  const options = { timeout: 300_000, env: { ...process.env, XDG_CONFIG_HOME: stellarHome } };
  await run("stellar", ["keys", "generate", "e2e-admin", "--network", "local", "--fund"], options);
  // A fresh network has no token contract for XLM. Anyone may deploy it, once.
  await run(
    "stellar",
    ["contract", "asset", "deploy", "--asset", "native", "--source-account", "e2e-admin", "--network", "local"],
    options,
  ).catch((error: { stderr?: string }) => {
    if (!error.stderr?.includes("ExistingValue")) throw error;
  });
  const deploy = async (...extra: string[]) => {
    const { stdout } = await run(
      "node",
      [
        resolve(repoRoot, "packages/stellar/dist/cli/deploy-vault.js"),
        ...["--network", "local", "--source", "e2e-admin", "--allow-asset", "native", "--json", ...extra],
      ],
      options,
    );
    return (JSON.parse(stdout) as { vault: string }).vault;
  };
  const admin = (await run("stellar", ["keys", "address", "e2e-admin"], options)).stdout.trim();
  // One after the other: both use the same account's sequence number.
  const onboarding = await deploy();
  const operations = await deploy("--operator", admin);
  // Belongs to the operations tests too: holds 7 XLM before Centrava knows it, so it cannot match.
  const funded = await deploy();
  const xlm = await run("stellar", ["contract", "id", "asset", "--asset", "native", "--network", "local"], options);
  await run(
    "stellar",
    [
      ...["contract", "invoke", "--id", xlm.stdout.trim(), "--source-account", "e2e-admin", "--network", "local"],
      ...["--", "transfer", "--from", "e2e-admin", "--to", funded, "--amount", "70000000"],
    ],
    options,
  );
  return { onboarding, operations, funded, developers: await deploy(), shop: await deploy() };
}

async function ready(name: string, url: string, child: ChildProcess, logFile: string): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) break;
    if ((await fetch(url).catch(() => undefined))?.ok) return;
    await new Promise((done) => setTimeout(done, 500));
  }
  const log = await readFile(logFile, "utf8");
  throw new Error(`${name} did not become ready\n${log.split("\n").slice(-40).join("\n")}`);
}

export default async function startStack(): Promise<() => Promise<void>> {
  const home = await mkdtemp(join(tmpdir(), "centrava-web-e2e-"));
  const children: ChildProcess[] = [];
  let database: TestDatabase | undefined;

  const stop = async () => {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = new Promise((done) => child.once("exit", done));
        child.kill("SIGTERM");
        const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
        await exited;
        clearTimeout(timer);
      }),
    );
    await database?.stop();
    await rm(home, { recursive: true, force: true });
  };

  const start = async (
    name: string,
    cwd: string,
    args: string[],
    env: Record<string, string>,
    readyUrl: string,
  ): Promise<string> => {
    const logFile = join(home, `${name}.log`);
    const log = openSync(logFile, "w");
    const child = spawn(process.execPath, args, {
      cwd: resolve(repoRoot, cwd),
      // Only what is listed: nothing from the developer's shell or .env.
      env: { PATH: process.env["PATH"], ...env },
      stdio: ["ignore", log, log],
    });
    children.push(child);
    await ready(name, readyUrl, child, logFile);
    return logFile;
  };

  try {
    const vaults = await deployVaults(home);
    database = await startTestDatabase();
    await runMigrations(database.urls.owner);
    await seedDemo(database.urls.owner); // the asset catalogue

    const webhooks = {
      WEBHOOK_SECRET_KEK: secret(),
      // The tests receive webhooks on 127.0.0.1. Production refuses this setting.
      ALLOW_HTTP_WEBHOOKS: "true",
    };
    const stellar = {
      STELLAR_NETWORK: "local",
      STELLAR_RPC_URLS: RPC_URL,
      STELLAR_NETWORK_PASSPHRASE: STELLAR_PASSPHRASES.local,
    };
    const apiLog = await start(
      "api",
      "apps/api",
      ["dist/main.js"],
      {
        ...stellar,
        ...webhooks,
        // Development only because emails then go to the log, where the tests read their links.
        NODE_ENV: "development",
        LOG_LEVEL: "info",
        APP_URL: WEB_URL,
        API_URL,
        API_PORT: portOf(API_URL),
        API_METRICS_PORT,
        DATABASE_URL_APP: database.urls.app,
        DATABASE_URL_AUTH: database.urls.auth,
        BETTER_AUTH_URL: API_URL,
        BETTER_AUTH_SECRET: secret(),
        API_KEY_PEPPER_V1: secret(),
        PASSWORD_BREACH_CHECK: "off",
      },
      `${API_URL}/readyz`,
    );
    const indexerEnv = {
      ...stellar,
      NODE_ENV: "production",
      LOG_LEVEL: "info",
      INDEXER_PORT: portOf(INDEXER_URL),
      DATABASE_URL_SYSTEM: database.urls.system,
    };
    await start("indexer", "apps/indexer", ["dist/main.js"], indexerEnv, `${INDEXER_URL}/readyz`);
    const indexerPid = children.at(-1)?.pid;
    await start(
      "worker",
      "apps/worker",
      ["dist/main.js"],
      {
        ...stellar,
        ...webhooks,
        NODE_ENV: "development",
        LOG_LEVEL: "info",
        WORKER_PORT: portOf(WORKER_URL),
        DATABASE_URL_SYSTEM: database.urls.system,
      },
      `${WORKER_URL}/readyz`,
    );
    await start(
      "docs",
      "apps/docs",
      ["node_modules/next/dist/bin/next", "start", "--port", portOf(DOCS_URL)],
      { NODE_ENV: "production" },
      `${DOCS_URL}/healthz`,
    );
    await start(
      "web",
      "apps/web",
      ["node_modules/next/dist/bin/next", "start", "--port", portOf(WEB_URL)],
      { NODE_ENV: "production", API_URL, API_PUBLIC_URL: API_URL, DOCS_URL },
      `${WEB_URL}/healthz`,
    );

    // Playwright passes the environment on to the test process.
    process.env["E2E_VAULT"] = vaults.onboarding;
    process.env["E2E_OPERATIONS_VAULT"] = vaults.operations;
    process.env["E2E_FUNDED_VAULT"] = vaults.funded;
    process.env["E2E_DEVELOPERS_VAULT"] = vaults.developers;
    process.env["E2E_SHOP_VAULT"] = vaults.shop;
    process.env["E2E_DATABASE_URL"] = database.urls.owner;
    process.env["E2E_API_LOG"] = apiLog;
    process.env["E2E_STELLAR_HOME"] = home;
    // The demo kills the indexer and starts it again (demo/mvp.demo.ts).
    process.env["E2E_INDEXER"] = JSON.stringify({ pid: indexerPid, env: indexerEnv });
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}
