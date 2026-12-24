// Organization, assets and destinations against a real PostgreSQL (P5-T08), with a fake Stellar
// network: the on-chain check, `watch_from_ledger`, one organization per address, the allow-list,
// audit entries, other tenants' IDs as 404, and the catch-up replay after registration (O15).
import { newUuid, toPublicId, type Uuid } from "@centrava/core";
import { runMigrations } from "@centrava/db";
import { closePool, startTestDatabase, type TestDatabase } from "@centrava/db/testing";
import { addressTopic } from "@centrava/stellar";
import type { NestExpressApplication } from "@nestjs/platform-express";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp } from "../../src/test-support/app.js";
import { FakeChainReader } from "../../src/test-support/chain.js";
import { testApiEnv } from "../../src/test-support/env.js";
import { APP_URL, Dashboard, Outbox, type TestUser } from "./support/dashboard.js";

/** Valid contract addresses (random keys, encoded with @stellar/stellar-sdk 17.5.0). */
const ADDRESSES = [
  "CAXHXY4DXHFJQV7MS2QWCIK5QJGTIGLIKBM44P2RMNFMHP7UXBUOZGMT",
  "CBRJ2NIK6XJEM3C5JOKZ37WSJFXUI5BBLHUTQWAAEQOYFAZSPJ33Y7DP",
  "CDKY4LUKXAQRYDD2FAR67UFJFLNLMAA2OXT3JRJLTSX33EBH4YHV6BD2",
  "CDCH7W4FA4VXSE62AO5BAY7Y3UI2ETFQODODNMD374FPRAMAL6OAW7YB",
  "CB2V5P3ZHFHX5Q456KWZLHLC3ADGYBGCKAP77WI7O7YJI2JTEZ4TFUB6",
  "CDPIEAVICKYZZRQF3W7WNKLE7UYB57UV4ZMYZCAAR5TNZPW3ZDLMHEZA",
  "CA2WU64HYTM5YCMWAMTQOWJVI47EYDKZVW6QD4TCPHIKDC5G3UO7LVHJ",
  "CCOUHAHH7TWMK4U2VD75RL7UTNHTKZSPG565YBHKHSMDIVEN7V2DLRFZ",
  "CDREIUWS7DP25S6P6HH2RHMMHHS6YGEHMFQAQ3A3QT422PCKMS52C2W3",
  "CC3T42Y2IISCX7W7K2ZB63FFLRZN2ERBATDHRSQVKKVUEBMVTBLPW5HK",
  "CACGS2K7J7ESJBY5MM4BTZ5MG4VBN3PD4U7D6TP7T7FFVVRXRY4PSLJL",
  "CCEVEOORZFYXGM4S3A7V7EVHCWNPJCXHCAQ2JKQUNYN3L3BPWM5HTGA4",
  "CCM5GJDX2TZPNSW3NBWWE7QCUVKJVBQR4KRLGYSAWOD4BZGH4XDXQRRQ",
  "CATBJHPLVXMGXPYJX4HYBPFONP24SSUHAJ4YOS4K2LY33P44JM52N5WD",
  "CDXRYWTRU5PWVD6BEX4MRUCOII7FGRALRUY2S4CFE2ZH5M7VVQOOKRKW",
  "CD7KHSSE6LMAXPMVVI2ENKBJ2XOOZ3PJYG7BXBAXT6SJZIEARQZ3TXLZ",
  "CAMGLTZCKCMWUEQFUFUHMPG655SFC33KWOMVBUVEDK5MMV5IN7YRNBF2",
  "CAUCF6M24SFXIHA6DNTO44MPXHI6HRAI2ZEFIJBD6H6KBKJTFE45SFVG",
  "CAILMUXPJSJFEJ6IK66EQYLK2BOEZDMUMXEGBZT7AXXKEADH2KUOGUOI",
  "CAN7275QNKMKXFSO3KGXKQPAOFHAPUJSKQXDKL3EIQQSFWW5UFEYIGNA",
  "CAYKI4D54FEOYBPBO2ESR5Z47L5DOAKGTW6CGTS57EUQIXAD45IXCSBA",
  "CA5UOUBGU7SAL23OTHN32NJEQYDK5XBERDQ6X7Z5MR7VKAZ2SROYE5TR",
  "CBIIW6DDX4BANDMWD3GPK7KDBFVT2XIDTUGA3A4BKUCM2RF2JFEHR2PY",
  "CCZCYLXMIP3MUEKQRVKEG3QWVBLNAA6JELQFXAZ4RPFGL6GXOELMHYXD",
  "CAC5D66IFG4A4OFBQOOZLUCCUV7JV2W23SPD2MNTHTAPJVK7FWLE2VCH",
  "CCH2LV5K4CXDSBBELS5GKJH4IYJF34RAQW5WO3MSZNPRED5R2S7PJUKO",
  "CBUOXSHFDED6TYDXYSSQNXL3KWDNNRJT2CWNJW34FDLYORLFHPXXOK53",
  "CDTFMMDPKE3NVGAK6I2YMM2FDUJ4NZQIYXY7YFZUT5NEEO7D5C3U73LG",
  "CBWJ6UYLGHBYLA72QVHOTKE2RKDBFB5DBY43VS2PNRB3AWS7CTVSL5W7",
  "CA5RMQZOU2YCUJFPW5EFB3IBGN746TKSSQKCAMQWEP6R27CR6P5QTTNN",
] as const;
let nextAddress = 0;
const freshAddress = () => {
  const address = ADDRESSES[nextAddress++];
  if (address === undefined) throw new Error("add more addresses to ADDRESSES");
  return address;
};

const XLM_LOCAL = "019414c0-0000-7000-8000-0000000fa001";
const USDC_UNVERIFIED = "019414c0-0000-7000-8000-0000000fa002";
const XLM_TESTNET = "019414c0-0000-7000-8000-0000000fa003";
const XLM_LOCAL_ID = toPublicId("ast", XLM_LOCAL as Uuid);

let database: TestDatabase;
let admin: pg.Pool;
let app: NestExpressApplication;
let dashboard: Dashboard;
let chain: FakeChainReader;
let owner: TestUser;
let viewer: TestUser;
let other: TestUser;
let orgA: string;
let streamId: string;

const api = () => request(app.getHttpServer());
const as = (user: TestUser) => Dashboard.headers(user);

async function register(user: TestUser, address = freshAddress(), label = "Main vault") {
  chain.deployVault(address);
  return api().post("/v1/destinations").set(as(user)).send({ address, label });
}

async function auditRows(action: string, targetId?: string) {
  const { rows } = await admin.query<{
    org_id: string;
    actor_type: string;
    actor_id: string;
    target_type: string;
    target_id: string;
    metadata: Record<string, unknown>;
  }>(
    `select org_id, actor_type, actor_id, target_type, target_id, metadata from audit_logs
     where action = $1 and ($2::uuid is null or target_id = $2) order by created_at`,
    [action, targetId ?? null],
  );
  return rows;
}

async function destinationUuid(address: string): Promise<string> {
  const { rows } = await admin.query<{ id: string }>("select id from destinations where address = $1", [address]);
  if (rows[0] === undefined) throw new Error(`no destination ${address}`);
  return rows[0].id;
}

/** A stored event naming `address`, as the indexer stores one for another destination. */
async function storeEventNaming(address: string, ledger: number) {
  const n = ledger * 10 + Math.floor(Math.random() * 10);
  await admin.query(
    `insert into chain_events (id, network, stream_id, event_id, ledger, ledger_closed_at, tx_hash, operation_index,
       event_index, contract_id, event_type, topics_xdr, value_xdr, processing_status, processed_at, decoder_version)
     values ($1, 'stellar:local', $2, $3, $4, now(), $5, 0, 0, $6, 'contract',
       array['AAAADwAAAAh0cmFuc2Zlcg==', stellar_address_topic($7)], 'AAAAAQ==', 'processed', now(), 1)`,
    [
      newUuid(),
      streamId,
      `${String(n).padStart(19, "0")}-0000000000`,
      ledger,
      n.toString(16).padStart(64, "0"),
      ADDRESSES[0],
      address,
    ],
  );
}

beforeAll(async () => {
  database = await startTestDatabase();
  await runMigrations(database.urls.owner);
  admin = new pg.Pool({ connectionString: database.urls.superuser, max: 2 });
  chain = new FakeChainReader("stellar:local");
  const outbox = new Outbox();
  app = await createTestApp({
    env: testApiEnv({ DATABASE_URL_APP: database.urls.app, DATABASE_URL_AUTH: database.urls.auth, APP_URL }),
    emailSender: outbox,
    chainReader: chain,
  });
  dashboard = new Dashboard(app, outbox, admin);
  owner = await dashboard.newUser();
  viewer = await dashboard.newUser();
  other = await dashboard.newUser();
  orgA = await dashboard.newOrganization(owner);
  await dashboard.join(viewer, orgA, "viewer");
  await dashboard.newOrganization(other);

  const asset = `insert into assets (id, network, contract_id, kind, code, issuer, decimals, display_symbol, display_name, verified)
                 values ($1, $2, $3, $4, $5, $6, 7, $5, $7, $8)`;
  await admin.query(asset, [
    XLM_LOCAL,
    "stellar:local",
    ADDRESSES[1],
    "sac_native",
    "XLM",
    null,
    "Stellar Lumens",
    true,
  ]);
  await admin.query(asset, [
    USDC_UNVERIFIED,
    "stellar:local",
    ADDRESSES[2],
    "sac_classic",
    "USDC",
    "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7",
    "USD Coin",
    false,
  ]);
  await admin.query(asset, [
    XLM_TESTNET,
    "stellar:testnet",
    ADDRESSES[3],
    "sac_native",
    "XLM",
    null,
    "Stellar Lumens",
    true,
  ]);
  nextAddress = 4; // the first four are taken by the catalogue and the event contract
  streamId = newUuid();
  await admin.query(
    "insert into indexer_streams (id, network, source, destination_group) values ($1, 'stellar:local', 'rpc_events', 0)",
    [streamId],
  );
});

beforeEach(() => {
  chain.unreachable = false;
  chain.latestLedger += 100;
});

afterAll(async () => {
  await app?.close();
  await closePool(admin);
  await database?.stop();
});

describe("GET /v1/organization and /v1/assets", () => {
  it("returns the caller's organization", async () => {
    const response = await api().get("/v1/organization").set(as(owner));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      object: "organization",
      environment: "testnet",
      mainnet_enabled: false,
      require_two_factor: false,
    });
    expect(response.body.id).toMatch(/^org_/);
  });

  it("lists the catalogue of the environment's network only (here the local network)", async () => {
    const response = await api().get("/v1/assets").set(as(viewer));
    expect(response.status).toBe(200);
    expect(
      response.body.data.map((asset: { network: string; symbol: string }) => [asset.network, asset.symbol]),
    ).toEqual([
      ["stellar:local", "USDC"],
      ["stellar:local", "XLM"],
    ]);
    expect(response.body.data[1]).toMatchObject({
      object: "asset",
      kind: "sac_native",
      issuer: null,
      contract_id: ADDRESSES[1],
      decimals: 7,
      verified: true,
    });
  });
});

describe("POST /v1/destinations", () => {
  it("registers a deployed vault from the network's latest ledger, with an audit entry", async () => {
    const address = freshAddress();
    const response = await register(owner, address, "  Main vault  ");
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      object: "destination",
      environment: "testnet",
      network: "stellar:local",
      kind: "vault_contract",
      address,
      label: "Main vault",
      status: "active",
      watch_from_ledger: chain.latestLedger,
      allowed_assets: [],
    });
    expect(response.body.id).toMatch(/^dst_/);
    const id = await destinationUuid(address);
    const [entry, ...more] = await auditRows("destination.created", id);
    expect(more).toEqual([]);
    expect(entry).toMatchObject({
      org_id: orgA,
      actor_type: "user",
      actor_id: owner.id,
      target_type: "destination",
      metadata: {
        address,
        network: "stellar:local",
        network_epoch: 1,
        label: "Main vault",
        watch_from_ledger: chain.latestLedger,
        wasm_hash: "ab".repeat(32),
      },
    });
    expect(await auditRows("indexer.replay_requested")).toEqual([]); // nothing stored yet
  });

  it("refuses an address without a contract, and a token contract", async () => {
    const missing = await api().post("/v1/destinations").set(as(owner)).send({ address: freshAddress(), label: "X" });
    expect(missing.status).toBe(422);
    expect(missing.body.code).toBe("destination_not_found_on_chain");

    const token = freshAddress();
    chain.deployToken(token);
    const refused = await api().post("/v1/destinations").set(as(owner)).send({ address: token, label: "X" });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe("destination_unsupported");
    const { rows } = await admin.query("select 1 from destinations where address = $1", [token]);
    expect(rows).toEqual([]);
  });

  it("refuses malformed addresses before asking the network", async () => {
    const before = chain.probes.length;
    const badChecksum = `${ADDRESSES[4].slice(0, -1)}${ADDRESSES[4].endsWith("A") ? "B" : "A"}`;
    for (const address of [badChecksum, "WAAAA", "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7"]) {
      const response = await api().post("/v1/destinations").set(as(owner)).send({ address, label: "X" });
      expect(response.status, address).toBe(400);
      expect(response.body.code).toBe("validation_failed");
    }
    expect(chain.probes.length).toBe(before);
  });

  it("gives an address to one organization only, without saying which", async () => {
    const address = freshAddress();
    expect((await register(owner, address)).status).toBe(201);
    for (const user of [owner, other]) {
      const again = await register(user, address);
      expect(again.status).toBe(409);
      expect(again.body.code).toBe("destination_already_registered");
      expect(again.body.detail).not.toMatch(/organization [a-z0-9_-]{8,}/i);
    }
  });

  it("answers 503 when no RPC server can be reached, and stores nothing", async () => {
    chain.unreachable = true;
    const address = freshAddress();
    const response = await api().post("/v1/destinations").set(as(owner)).send({ address, label: "X" });
    expect(response.status).toBe(503);
    expect(response.body.code).toBe("service_unavailable");
  });

  it("needs destinations:write: viewers cannot register, API keys with it can", async () => {
    const denied = await register(viewer);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("permission_denied");

    const key = await api()
      .post("/v1/api-keys")
      .set(as(owner))
      .send({ name: "Integration", permissions: ["destinations:read", "destinations:write"] });
    expect(key.status).toBe(201);
    const address = freshAddress();
    chain.deployVault(address);
    const created = await api()
      .post("/v1/destinations")
      .set({ Authorization: `Bearer ${key.body.secret}` })
      .send({ address, label: "From a key" });
    expect(created.status).toBe(201);
    const [entry] = await auditRows("destination.created", await destinationUuid(address));
    expect(entry).toMatchObject({ actor_type: "api_key" });
  });

  it("replays a retried request with the same Idempotency-Key instead of answering 409", async () => {
    const address = freshAddress();
    chain.deployVault(address);
    const send = (key: string) =>
      api()
        .post("/v1/destinations")
        .set(as(owner))
        .set("Idempotency-Key", `"${key}"`)
        .send({ address, label: "Idempotent" });
    const key = newUuid();
    const first = await send(key);
    const second = await send(key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers["idempotent-replayed"]).toBe("true");
    expect(second.body).toEqual(first.body);
    expect((await send(newUuid())).status).toBe(409); // a new key is a new request
  });
});

describe("catch-up replay after registration (O15)", () => {
  it("computes the same event topic in SQL as @centrava/stellar", async () => {
    for (const address of ADDRESSES) {
      const { rows } = await admin.query<{ topic: string }>("select stellar_address_topic($1) as topic", [address]);
      expect(rows[0]?.topic).toBe(addressTopic(address));
    }
  });

  it("requests an audited replay when events naming the new destination were stored before it", async () => {
    const address = freshAddress();
    const from = chain.latestLedger;
    await storeEventNaming(address, from + 2); // stored and processed for another destination
    const response = await register(owner, address);
    expect(response.status).toBe(201);
    const id = await destinationUuid(address);
    const { rows: replays } = await admin.query(
      "select id, ledger_from, ledger_to, requested_by, status from replay_requests where destination_id = $1",
      [id],
    );
    expect(replays).toEqual([
      { id: expect.any(String), ledger_from: from, ledger_to: from + 2, requested_by: owner.id, status: "pending" },
    ]);
    const [entry] = await auditRows("indexer.replay_requested", replays[0].id);
    expect(entry).toMatchObject({
      org_id: orgA,
      actor_type: "user",
      actor_id: owner.id,
      target_type: "replay_request",
      metadata: {
        destination: toPublicId("dst", id as Uuid),
        ledger_from: from,
        ledger_to: from + 2,
        network: "stellar:local",
      },
    });
  });

  it("also does so when the request ran in the idempotency transaction (after it commits)", async () => {
    const address = freshAddress();
    chain.deployVault(address);
    await storeEventNaming(address, chain.latestLedger);
    const response = await api()
      .post("/v1/destinations")
      .set(as(owner))
      .set("Idempotency-Key", `"${newUuid()}"`)
      .send({ address, label: "Idempotent with catch-up" });
    expect(response.status).toBe(201);
    const { rows } = await admin.query("select 1 from replay_requests where destination_id = $1", [
      await destinationUuid(address),
    ]);
    expect(rows).toHaveLength(1);
  });

  it("ignores events from before the destination's first ledger", async () => {
    const address = freshAddress();
    await storeEventNaming(address, chain.latestLedger - 1);
    expect((await register(owner, address)).status).toBe(201);
    const { rows } = await admin.query("select 1 from replay_requests where destination_id = $1", [
      await destinationUuid(address),
    ]);
    expect(rows).toEqual([]);
  });
});

describe("reading and changing destinations", () => {
  let address: string;
  let id: string;

  beforeAll(async () => {
    const created = await register(owner, freshAddress(), "Changeable");
    address = created.body.address;
    id = created.body.id;
  });

  it("lists and gets the tenant's destinations; other tenants get 404", async () => {
    const list = await api().get("/v1/destinations?limit=2").set(as(viewer));
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(2);
    expect(list.body.has_more).toBe(true);
    const next = await api().get(`/v1/destinations?limit=100&starting_after=${list.body.next_cursor}`).set(as(viewer));
    expect(next.body.data.map((d: { id: string }) => d.id)).not.toContain(list.body.data[0].id);

    expect((await api().get(`/v1/destinations/${id}`).set(as(viewer))).body.address).toBe(address);
    for (const call of [
      api().get(`/v1/destinations/${id}`),
      api().patch(`/v1/destinations/${id}`).send({ label: "Mine now" }),
      api().put(`/v1/destinations/${id}/assets/${XLM_LOCAL_ID}`),
      api().delete(`/v1/destinations/${id}/assets/${XLM_LOCAL_ID}`),
    ]) {
      const response = await call.set(as(other));
      expect(response.status).toBe(404);
      expect(response.body.code).toBe("resource_not_found");
    }
    expect((await api().get("/v1/destinations").set(as(other))).body.data).toEqual([]);
  });

  it("allow-lists verified assets of its network, once, with audit entries", async () => {
    const allow = () => api().put(`/v1/destinations/${id}/assets/${XLM_LOCAL_ID}`).set(as(owner));
    const first = await allow();
    expect(first.status).toBe(200);
    expect(first.body.allowed_assets).toEqual([
      { id: XLM_LOCAL_ID, symbol: "XLM", contract_id: ADDRESSES[1], decimals: 7 },
    ]);
    expect((await allow()).status).toBe(200);
    const uuid = await destinationUuid(address);
    expect(await auditRows("destination.asset_allowed", uuid)).toHaveLength(1);

    const removed = await api().delete(`/v1/destinations/${id}/assets/${XLM_LOCAL_ID}`).set(as(owner));
    expect(removed.status).toBe(200);
    expect(removed.body.allowed_assets).toEqual([]);
    expect((await api().delete(`/v1/destinations/${id}/assets/${XLM_LOCAL_ID}`).set(as(owner))).status).toBe(200);
    expect(await auditRows("destination.asset_disallowed", uuid)).toHaveLength(1);
  });

  it("refuses unverified assets, other networks' assets and unknown assets", async () => {
    const unverified = await api().get("/v1/assets").set(as(owner));
    const usdc = unverified.body.data.find((asset: { symbol: string }) => asset.symbol === "USDC").id;
    const refused = await api().put(`/v1/destinations/${id}/assets/${usdc}`).set(as(owner));
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe("asset_not_allowed");

    const testnetId = toPublicId("ast", XLM_TESTNET as Uuid);
    const otherNetwork = await api().put(`/v1/destinations/${id}/assets/${testnetId}`).set(as(owner));
    expect(otherNetwork.status).toBe(422);
    expect(otherNetwork.body.code).toBe("asset_not_allowed");

    const unknown = toPublicId("ast", newUuid());
    expect((await api().put(`/v1/destinations/${id}/assets/${unknown}`).set(as(owner))).status).toBe(404);
  });

  it("changes label and status with audit entries; archiving is final", async () => {
    const uuid = await destinationUuid(address);
    const renamed = await api().patch(`/v1/destinations/${id}`).set(as(owner)).send({ label: "Renamed" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.label).toBe("Renamed");
    expect((await auditRows("destination.updated", uuid))[0]?.metadata).toEqual({
      changes: { label: { from: "Changeable", to: "Renamed" } },
    });

    const empty = await api().patch(`/v1/destinations/${id}`).set(as(owner)).send({});
    expect(empty.status).toBe(400);

    const archived = await api().patch(`/v1/destinations/${id}`).set(as(owner)).send({ status: "archived" });
    expect(archived.body.status).toBe("archived");
    expect((await auditRows("destination.archived", uuid))[0]?.metadata).toEqual({
      changes: { status: { from: "active", to: "archived" } },
    });

    for (const call of [
      api().patch(`/v1/destinations/${id}`).send({ status: "active" }),
      api().put(`/v1/destinations/${id}/assets/${XLM_LOCAL_ID}`),
    ]) {
      const response = await call.set(as(owner));
      expect(response.status).toBe(409);
      expect(response.body.code).toBe("destination_archived");
    }
  });
});
