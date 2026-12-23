// Crash-injection suite for the indexer pipeline (plan P4-T10) against real PostgreSQL.
//
// How it works, with no test hooks in production code:
// 1. A template database holds the schema, a small fixed universe (two organizations, three vaults,
//    customers, an allow-listed asset) and fault triggers: BEFORE and AFTER every INSERT, UPDATE
//    and DELETE statement on every table, plus deferred triggers that fire at COMMIT. Each trigger
//    takes a number from a sequence (sequences ignore rollbacks), so every step boundary of TX1
//    (ingest), TX2 (processing), replays and audit writes has a stable number.
// 2. A clean run of a fixed workload (pages with re-read duplicates, processing, a replay) records
//    every boundary and the final state.
// 3. For every boundary and two failure modes, a fresh copy of the template runs the workload with
//    a fault at exactly that boundary, the "process" is thrown away, a new one runs the same
//    workload from the start (as a restarted indexer would), and the final state must equal the
//    clean run's.
//    - crash: SQLSTATE 57P01 (what a killed connection looks like). Not counted against the event.
//    - error: SQLSTATE P0001 (an ordinary failure). The processor counts an attempt and retries.
import { writeFileSync } from "node:fs";
import { newUuid, type Uuid } from "@centrava/core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readStreamPosition, storePage } from "../../src/indexer/ingest.js";
import { ensureLiveStream } from "../../src/indexer/streams.js";
import { runMigrations } from "../../src/migrate.js";
import {
  type DecodeOutcome,
  type EventDecoder,
  type MovementRouting,
  processPendingEvents,
} from "../../src/processor/process-event.js";
import { requestReplay, runPendingReplays } from "../../src/processor/replay.js";
import * as schema from "../../src/schema/index.js";
import {
  createAppDatabase,
  createSystemDatabase,
  type SystemDatabase,
  type TenantPrincipal,
} from "../../src/tenant.js";
import { addressRow, customerRow, destinationRow, fakeAddress } from "../factories.js";
import { startTestDatabase, type TestDatabase } from "../support/postgres.js";
import { asOwner, insertOrganization } from "../support/tenants.js";

const { customers, depositAddresses, destinationAssets, destinations } = schema;

const NETWORK = "stellar:testnet" as const;
const KEY = { network: NETWORK, networkEpoch: 1 };
const TEMPLATE = "centrava";
const USDC = { id: newUuid() as Uuid, contractId: fakeAddress("C") };
const FAKE_TOKEN = fakeAddress("C");
const TENANT: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const OTHER: TenantPrincipal = { orgId: newUuid(), environment: "testnet" };
const REPLAY_REASON = "crash-injection: replay ledgers 2000-2006";
const OPERATOR = newUuid() as Uuid;
const topic = (address: string) => `topic:${address}`;

type Mode = "crash" | "error";

let database: TestDatabase;
let superuser: pg.Client; // on the maintenance database, to create and drop copies
let streamId: string;
let runNumber = 0;

// ---------------------------------------------------------------- the fixed universe and workload

interface Vault {
  readonly id: Uuid;
  readonly address: string;
  readonly customerRoutingId: bigint;
}
let v1: Vault;
let v2: Vault;
let v3: Vault;
let disabledRoutingId: bigint;

interface Ev {
  readonly eventId: string;
  readonly ledger: number;
  readonly txHash: string;
  readonly contractId: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly outcome: (e: Ev) => DecodeOutcome;
}

const outcomes = new Map<string, DecodeOutcome>();
const decoder: EventDecoder = {
  version: 1,
  decode: (raw) => outcomes.get(raw.eventId) ?? { status: "skip", reason: "other_event" },
};

const endOf = (ledger: number) => `${((BigInt(ledger) << 32n) | 0xffff_ffffn).toString().padStart(19, "0")}-4294967295`;
const eventIdAt = (ledger: number) => `${(BigInt(ledger) << 32n).toString().padStart(19, "0")}-0000000000`;

/** The events of the workload, one per ledger from 2000. */
function workloadEvents(): Ev[] {
  const external = fakeAddress("G");
  const transfer =
    (amount: bigint, routing: MovementRouting = { kind: "none" }) =>
    (e: Ev): DecodeOutcome => ({
      status: "ok",
      event: {
        decoderVersion: 1,
        kind: "transfer",
        eventId: e.eventId,
        ledger: e.ledger,
        txHash: e.txHash,
        operationIndex: 0,
        contractId: e.contractId,
        from: e.from,
        to: e.to,
        amount,
        routing,
      },
    });
  const specs: Array<Omit<Ev, "eventId" | "ledger" | "txHash">> = [
    // attributed deposit, unknown routing ID, outflow, internal transfer, cross-organization payment
    {
      contractId: USDC.contractId,
      from: external,
      to: v1.address,
      outcome: transfer(1_000n, u64(v1.customerRoutingId)),
    },
    { contractId: USDC.contractId, from: external, to: v2.address, outcome: transfer(2_000n, u64(2n ** 62n)) },
    { contractId: USDC.contractId, from: v1.address, to: external, outcome: transfer(300n) },
    { contractId: USDC.contractId, from: v1.address, to: v2.address, outcome: transfer(200n) },
    {
      contractId: USDC.contractId,
      from: v3.address,
      to: v1.address,
      outcome: transfer(5_000n, u64(v1.customerRoutingId)),
    },
    // a fake token, an undecodable event of a verified asset, a non-payment
    { contractId: FAKE_TOKEN, from: external, to: v2.address, outcome: transfer(9_999n) },
    {
      contractId: USDC.contractId,
      from: external,
      to: v1.address,
      outcome: () => ({ status: "error", reason: "malformed_value", detail: "value is not an i128" }),
    },
    {
      contractId: USDC.contractId,
      from: external,
      to: v1.address,
      outcome: () => ({ status: "skip", reason: "approve" }),
    },
    // a disabled deposit address, a text memo
    { contractId: USDC.contractId, from: external, to: v1.address, outcome: transfer(70n, u64(disabledRoutingId)) },
    {
      contractId: USDC.contractId,
      from: external,
      to: v3.address,
      outcome: transfer(80n, { kind: "text", value: "inv" }),
    },
  ];
  return specs.map((spec, i) => {
    const ledger = 2_000 + i;
    return { ...spec, ledger, eventId: eventIdAt(ledger), txHash: (i + 1).toString(16).padStart(64, "a") };
  });
}

function u64(value: bigint) {
  return { kind: "u64" as const, value };
}

let events: Ev[];

const pageEvent = (e: Ev) => ({
  eventId: e.eventId,
  type: "contract",
  ledger: e.ledger,
  ledgerClosedAt: "2026-12-23T10:00:00Z",
  txHash: e.txHash,
  operationIndex: 0,
  contractId: e.contractId,
  topicsXdr: [e.from, e.to].filter((x): x is string => x !== null).map(topic),
  valueXdr: "AAAACgAAAAAAAAAAAAAAAAAAAAE=",
});

/** Three pages; later ones re-read events already stored (as after a restart). */
function pages() {
  const at = (...indexes: number[]) => indexes.map((i) => pageEvent(events[i] as Ev));
  return [
    { cursor: endOf(2_003), cursorLedger: 2_003, events: at(0, 1, 2) },
    { cursor: endOf(2_006), cursorLedger: 2_006, events: at(2, 3, 4, 5) },
    { cursor: endOf(2_010), cursorLedger: 2_010, events: at(5, 6, 7, 8, 9, 0) },
  ];
}

type Step =
  { readonly type: "ingest"; readonly page: number } | { readonly type: "process" } | { readonly type: "replay" };
const STEPS: readonly Step[] = [
  { type: "ingest", page: 0 },
  { type: "process" },
  { type: "ingest", page: 1 },
  { type: "replay" },
  { type: "process" },
  { type: "ingest", page: 2 },
  { type: "process" },
];

/**
 * The indexer's work, written to be restartable the way the real one is: ingest resumes from the
 * stored cursor, the operator's replay is requested once, processing drains the queue.
 */
async function workload(system: SystemDatabase, client: pg.Client): Promise<void> {
  const all = pages();
  for (const step of STEPS) {
    switch (step.type) {
      case "ingest": {
        const page = all[step.page];
        if (page === undefined) throw new Error("no such page");
        const position = await readStreamPosition(system, streamId);
        if (position?.cursor !== null && position?.cursor !== undefined && position.cursor >= page.cursor) break;
        const result = await storePage(system, { id: streamId, ...KEY }, position?.cursor ?? null, page);
        expect(result.status).toBe("stored");
        break;
      }
      case "replay": {
        const asked = await client.query("select 1 from replay_requests where reason = $1", [REPLAY_REASON]);
        if (asked.rowCount === 0) {
          await requestReplay(system, {
            ...KEY,
            ledgerFrom: 2_000,
            ledgerTo: 2_006,
            requestedBy: OPERATOR,
            actorLabel: "crash-injection operator",
            reason: REPLAY_REASON,
          });
        }
        await runPendingReplays(system, KEY, topic);
        break;
      }
      case "process":
        for (;;) {
          const result = await processPendingEvents(system, KEY, decoder, { maxEvents: 100 });
          if (result.idle) break; // a `retry` result means: try that event again now
        }
        break;
    }
  }
}

// ---------------------------------------------------------------- the final state

/**
 * Everything the pipeline produces, without generated IDs and timestamps (those differ between
 * runs). Universe IDs (organizations, vaults, customers) come from the template, so they match.
 */
async function finalState(client: pg.Client, mode: Mode | "clean"): Promise<Record<string, unknown>> {
  const q = async (sql: string) => (await client.query(sql)).rows;
  const attemptColumns = mode === "error" ? "" : ", attempts, last_error";
  return {
    stream: await q("select cursor, cursor_ledger, status from indexer_streams order by destination_group"),
    chainEvents: await q(
      `select event_id, processing_status, decoder_version${attemptColumns} from chain_events order by event_id`,
    ),
    deposits: await q(
      `select c.event_id, d.destination_id, d.amount::text, d.attribution_status, d.unmatched_reason,
              d.customer_id, d.deposit_address_id, d.routing_kind, d.routing_value, d.posting_status,
              d.chain_status, d.decoder_version, j.type as entry_type
         from deposits d join chain_events c on c.id = d.chain_event_id
         left join journal_entries j on j.id = d.journal_entry_id
        order by c.event_id, d.destination_id`,
    ),
    outflows: await q(
      `select c.event_id, o.destination_id, o.amount::text, j.type as entry_type
         from outflows o join chain_events c on c.id = o.chain_event_id
         left join journal_entries j on j.id = o.journal_entry_id
        order by c.event_id, o.destination_id`,
    ),
    entries: await q(
      `select j.type, j.source_type, j.ledger_seq,
              string_agg(a.type || ':' || coalesce(a.customer_id, a.destination_id)::text || '=' || p.amount, ','
                         order by a.type, coalesce(a.customer_id, a.destination_id)::text, p.amount) as postings
         from journal_entries j join ledger_postings p on p.journal_entry_id = j.id
         join ledger_accounts a on a.id = p.account_id
        group by j.id order by 1, 3, 4`,
    ),
    balances: await q(
      `select a.org_id, a.type, a.destination_id, a.customer_id, sum(p.amount)::text as balance
         from ledger_accounts a join ledger_postings p on p.account_id = a.id
        group by a.id order by 1, 2, 3, 4`,
    ),
    accounts: await q("select org_id, type, destination_id, customer_id from ledger_accounts order by 1, 2, 3, 4"),
    outbox: await q(
      `select org_id, type, api_version, count(*)::int as n, count(distinct event_key)::int as keys
         from outbox_events group by 1, 2, 3 order by 1, 2, 3`,
    ),
    exceptions: await q(
      `select org_id, type, severity, status, subject_type,
              regexp_replace(dedupe_key, '[0-9a-f]{8}-[0-9a-f-]{27}', '<id>', 'g') as dedupe_key
         from exceptions order by 1, 2, 6`,
    ),
    exceptionEvents: await q(
      `select x.type, e.action, count(*)::int as n
         from exception_events e join exceptions x on x.id = e.exception_id group by 1, 2 order by 1, 2`,
    ),
    // Not affected_count: how many events a replay resets depends on what was already processed
    // when it ran (a restart processes first). The business outcome must not depend on it.
    replays: await q("select status, ledger_from, ledger_to, reason from replay_requests order by ledger_from"),
    audit: await q("select action, count(*)::int as n from audit_logs group by 1 order by 1"),
  };
}

// ---------------------------------------------------------------- one run on a fresh copy

/** A database URL for another database name on the same server. */
const urlFor = (url: string, name: string) => url.replace(/\/[^/]+$/, `/${name}`);

interface RunResult {
  readonly state: Record<string, unknown>;
  /** Boundaries passed (the sequence's last value). */
  readonly hits: number;
  readonly firstAttemptError: unknown;
  /** Clean run only: what each boundary is. */
  readonly labels: ReadonlyMap<number, string>;
}

async function run(target: number, mode: Mode): Promise<RunResult> {
  runNumber++;
  const name = `crash_${runNumber}`;
  await superuser.query(`create database ${name} template ${TEMPLATE} owner centrava_owner`);
  await superuser.query(`revoke all on database ${name} from public`);
  await superuser.query(`grant connect on database ${name} to centrava_app, centrava_system, centrava_readonly`);
  const client = new pg.Client({ connectionString: urlFor(database.urls.superuser, name) });
  await client.connect();
  try {
    await client.query("update test_faults.config set target = $1, mode = $2", [target, mode]);
    let firstAttemptError: unknown = null;
    // The first process: it may die at the injected boundary.
    const first = createSystemDatabase({
      url: urlFor(database.urls.system, name),
      applicationName: "crash-first",
      max: 2,
    });
    try {
      await workload(first, client);
    } catch (error) {
      firstAttemptError = error;
    } finally {
      await first.close();
    }
    const hits = Number((await client.query("select last_value, is_called from test_faults.hits")).rows[0].last_value);
    // The restarted process: no more faults, same work from the start.
    await client.query("update test_faults.config set target = 0");
    const second = createSystemDatabase({
      url: urlFor(database.urls.system, name),
      applicationName: "crash-restart",
      max: 2,
    });
    try {
      await workload(second, client);
    } finally {
      await second.close();
    }
    const labels =
      target === 0
        ? new Map(
            (await client.query<{ hit: string; label: string }>("select hit, label from test_faults.log")).rows.map(
              (r) => [Number(r.hit), r.label],
            ),
          )
        : new Map<number, string>();
    return { state: await finalState(client, target === 0 ? "clean" : mode), hits, firstAttemptError, labels };
  } finally {
    await client.end();
    await superuser.query(`drop database ${name} with (force)`);
  }
}

// ---------------------------------------------------------------- setup

async function vault(app: ReturnType<typeof createAppDatabase>, tenant: TenantPrincipal): Promise<Vault> {
  const row = destinationRow(tenant, { label: "Vault", watchFromLedger: null });
  const customer = customerRow(tenant);
  const address = addressRow(tenant, customer.id, row.id);
  await app.tenantTx(tenant, async (tx) => {
    await tx.insert(destinations).values(row);
    await tx.insert(destinationAssets).values({ ...tenant, destinationId: row.id, assetId: USDC.id, network: NETWORK });
    await tx.insert(customers).values(customer);
    await tx.insert(depositAddresses).values(address);
  });
  return { id: row.id as Uuid, address: row.address, customerRoutingId: address.routingId };
}

/** Fault triggers on every table: statement boundaries, and COMMIT for the tables each TX writes. */
const FAULT_SQL = `
create schema test_faults;
create sequence test_faults.hits;
create table test_faults.config (target bigint not null, mode text not null);
insert into test_faults.config values (0, 'crash');
create table test_faults.log (hit bigint primary key, label text not null);

create function test_faults.hit() returns trigger language plpgsql security definer
set search_path = pg_catalog as $$
declare
  n bigint := nextval('test_faults.hits');
  label text := lower(tg_when) || ' ' || lower(tg_op) || ' ' || tg_table_name || ' (' || lower(tg_level) || ')';
  cfg record;
begin
  if tg_argv[0] = 'commit' then label := 'commit after ' || lower(tg_op) || ' ' || tg_table_name; end if;
  insert into test_faults.log values (n, label);
  select target, mode into cfg from test_faults.config;
  if n = cfg.target then
    if cfg.mode = 'crash' then
      raise exception 'injected crash at boundary % (%)', n, label using errcode = '57P01';
    end if;
    raise exception 'injected error at boundary % (%)', n, label;
  end if;
  return null;
end $$;

do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename not like '\\_\\_%' loop
    execute format('create trigger zz_fault_before before insert or update or delete on public.%I
                    for each statement execute function test_faults.hit()', t.tablename);
    execute format('create trigger zz_fault_after after insert or update or delete on public.%I
                    for each statement execute function test_faults.hit()', t.tablename);
  end loop;
  foreach t.tablename in array array['chain_events', 'indexer_streams', 'replay_requests', 'audit_logs'] loop
    execute format('create constraint trigger zz_fault_commit after insert or update on public.%I
                    deferrable initially deferred for each row execute function test_faults.hit(''commit'')',
                   t.tablename);
  end loop;
end $$;
`;

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  const setupSystem = createSystemDatabase({ url: database.urls.system, applicationName: "crash-setup", max: 2 });
  const app = createAppDatabase({ url: database.urls.app, applicationName: "crash-setup-api", max: 2 });
  await insertOrganization(database, TENANT.orgId, "org-crash");
  await insertOrganization(database, OTHER.orgId, "org-crash-other");
  await asOwner(
    database,
    `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
     values ($1, $2, $3, 'sac_classic', 'USDC', $4, 7, 'USDC', 'USDC', true)`,
    [USDC.id, NETWORK, USDC.contractId, fakeAddress("G")],
  );
  v1 = await vault(app, TENANT);
  v2 = await vault(app, TENANT);
  v3 = await vault(app, OTHER);
  const customer = customerRow(TENANT);
  const disabled = addressRow(TENANT, customer.id, v1.id, { status: "disabled", disabledAt: new Date() });
  await app.tenantTx(TENANT, async (tx) => {
    await tx.insert(customers).values(customer);
    await tx.insert(depositAddresses).values(disabled);
  });
  disabledRoutingId = disabled.routingId;
  streamId = (await setupSystem.systemTx((tx) => ensureLiveStream(tx, { ...KEY, destinationGroup: 0 }))).id;
  events = workloadEvents();
  for (const e of events) outcomes.set(e.eventId, e.outcome(e));
  await setupSystem.close();
  await app.close();

  const template = new pg.Client({ connectionString: database.urls.superuser });
  await template.connect();
  await template.query(FAULT_SQL);
  await template.end();
  // From here on nobody connects to the template; each run works on its own copy.
  superuser = new pg.Client({ connectionString: urlFor(database.urls.superuser, "postgres") });
  await superuser.connect();
});

afterAll(async () => {
  await superuser?.end();
  await database?.stop();
});

describe("crash injection (P4-T10)", () => {
  it(
    "a fault at any step boundary, followed by a restart, ends in the same state as a clean run",
    async () => {
      // The clean run: every boundary, and the state every faulted run must reach.
      const clean = await run(0, "crash");
      expect(clean.firstAttemptError).toBeNull();
      const boundaries = clean.hits;
      // Sanity: the workload did everything it should (rows, entries, exceptions, a replay).
      expect((clean.state["deposits"] as unknown[]).length).toBe(5);
      expect((clean.state["outflows"] as unknown[]).length).toBe(3);
      expect(clean.state["replays"]).toEqual([
        { status: "completed", ledger_from: 2_000, ledger_to: 2_006, reason: REPLAY_REASON },
      ]);
      expect(boundaries).toBeGreaterThan(100);

      const debug = process.env["CRASH_DEBUG"]; // "<mode>:<boundary>": print the difference for one run
      if (debug !== undefined) {
        const [mode, at] = debug.split(":");
        const one = await run(Number(at), mode as Mode);
        writeFileSync(
          process.env["CRASH_DEBUG_FILE"] ?? "crash-debug.json",
          JSON.stringify({
            clean: clean.state,
            faulted: one.state,
            error: String(one.firstAttemptError),
            boundaries: [...clean.labels],
          }),
        );
        return;
      }
      const failures: string[] = [];
      for (const mode of ["crash", "error"] as const) {
        for (let target = 1; target <= boundaries; target++) {
          const result = await run(target, mode);
          // The fault really fired (the counter passed it) and the run then completed.
          expect(result.hits).toBeGreaterThanOrEqual(target);
          if (mode === "crash") expect(result.firstAttemptError).not.toBeNull();
          try {
            expect(result.state).toEqual(mode === "crash" ? clean.state : stripAttempts(clean.state));
          } catch {
            failures.push(`${mode} at boundary ${target}: ${clean.labels.get(target) ?? "?"}`);
          }
        }
      }
      expect(failures).toEqual([]);
    },
    60 * 60_000,
  );
});

/** Error mode counts an attempt on the faulted event; compare everything else. */
function stripAttempts(state: Record<string, unknown>): Record<string, unknown> {
  const events = (state["chainEvents"] as Array<Record<string, unknown>>).map(
    ({ attempts: _a, last_error: _l, ...rest }) => rest,
  );
  return { ...state, chainEvents: events };
}
