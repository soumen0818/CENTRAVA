// Starts a throw-away PostgreSQL for integration tests, set up exactly like local development:
// the same pinned image and the same role script as infra/compose (one source of truth).
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const composeFile = `${repoRoot}infra/compose/docker-compose.yml`;
const createRolesScript = `${repoRoot}infra/compose/postgres/create-roles.sh`;

/** The postgres image pinned (by digest) in the compose file, so tests and dev never drift. */
function pinnedPostgresImage(): string {
  const match = /^\s*image:\s*(postgres:\S+@sha256:[0-9a-f]{64})\s*$/m.exec(readFileSync(composeFile, "utf8"));
  if (match?.[1] === undefined) throw new Error(`no digest-pinned postgres image found in ${composeFile}`);
  return match[1];
}

export interface TestDatabase {
  urls: {
    /** centrava_owner: runs migrations. */
    owner: string;
    /** centrava_app: the API role, subject to RLS. */
    app: string;
    /** centrava_system: indexer/worker role, BYPASSRLS. */
    system: string;
    /** centrava_auth: Better Auth in the API, identity tables only, BYPASSRLS. */
    auth: string;
    /** postgres superuser, for test setup that the roles must not be able to do. */
    superuser: string;
  };
  stop(): Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  const password = () => randomBytes(16).toString("hex");
  const pw = { superuser: password(), owner: password(), app: password(), system: password(), auth: password() };
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(pinnedPostgresImage())
    .withUsername("postgres")
    .withPassword(pw.superuser)
    .withDatabase("postgres")
    .withEnvironment({
      // Read only by create-roles.sh (host and port are irrelevant inside the container).
      DATABASE_URL_MIGRATE: `postgresql://centrava_owner:${pw.owner}@localhost/centrava`,
      DATABASE_URL_APP: `postgresql://centrava_app:${pw.app}@localhost/centrava`,
      DATABASE_URL_SYSTEM: `postgresql://centrava_system:${pw.system}@localhost/centrava`,
      DATABASE_URL_AUTH: `postgresql://centrava_auth:${pw.auth}@localhost/centrava`,
    })
    .withCopyFilesToContainer([
      { source: createRolesScript, target: "/docker-entrypoint-initdb.d/create-roles.sh", mode: 0o755 },
    ])
    .start();
  const at = `${container.getHost()}:${container.getPort()}`;
  return {
    urls: {
      owner: `postgresql://centrava_owner:${pw.owner}@${at}/centrava`,
      app: `postgresql://centrava_app:${pw.app}@${at}/centrava`,
      system: `postgresql://centrava_system:${pw.system}@${at}/centrava`,
      auth: `postgresql://centrava_auth:${pw.auth}@${at}/centrava`,
      superuser: `postgresql://postgres:${pw.superuser}@${at}/centrava`,
    },
    stop: async () => {
      await container.stop();
    },
  };
}
