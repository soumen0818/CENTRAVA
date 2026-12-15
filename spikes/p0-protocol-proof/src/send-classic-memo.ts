// P0-T08: classic payments to a G… account with each memo type, and to M… addresses.
// Confirms CAP-67: memo / M-id lands in `to_muxed_id` (M-id wins over memo). Beta groundwork.
// Resumable: each sent case is saved to state immediately; re-runs skip it.
import { createHash } from "node:crypto";
import { Asset, encodeMuxedAccount, encodeMuxedAccountToAddress, Memo, Operation } from "@stellar/stellar-sdk";
import { keypairOf, server, toJson, writeFixture } from "./lib/config.ts";
import { addrB64, decodeTokenEvent, fetchEvents, symB64 } from "./lib/events.ts";
import { readState, saveState, stateString, submit } from "./lib/tx.ts";

const sender = keypairOf("sender");
const admin = keypairOf("admin"); // a classic G… destination owned by the business
const ctest = new Asset("CTEST", stateString("issuer"));
const hashHex = createHash("sha256").update("centrava-p0-memo-hash").digest("hex");

// The destination must trust CTEST to receive it classically (unlike a contract vault).
try {
  await server.getTrustline(admin.publicKey(), ctest);
} catch {
  const t = await submit(admin, [Operation.changeTrust({ asset: ctest })]);
  console.log(`admin changeTrust ${t.hash}`);
}

const m1003 = encodeMuxedAccountToAddress(encodeMuxedAccount(admin.publicKey(), "1003"));
const m1004 = encodeMuxedAccountToAddress(encodeMuxedAccount(admin.publicKey(), "1004"));

interface Case {
  label: string;
  destination: string;
  asset: Asset;
  amount: string; // classic API: decimal string with up to 7 places (never a float)
  memo?: Memo;
  expect: unknown; // expected to_muxed_id
}
const cases: Case[] = [
  {
    label: "memo-id",
    destination: admin.publicKey(),
    asset: ctest,
    amount: "10.0000000",
    memo: Memo.id("1001"),
    expect: { type: "u64", value: "1001" },
  },
  {
    label: "memo-text",
    destination: admin.publicKey(),
    asset: Asset.native(),
    amount: "1.0000000",
    memo: Memo.text("cust-1002"),
    expect: { type: "string", value: "cust-1002" },
  },
  {
    label: "memo-hash",
    destination: admin.publicKey(),
    asset: Asset.native(),
    amount: "1.0000001",
    memo: Memo.hash(hashHex),
    expect: { type: "bytes", hex: hashHex },
  },
  {
    label: "memo-return",
    destination: admin.publicKey(),
    asset: Asset.native(),
    amount: "1.0000002",
    memo: Memo.return(hashHex),
    expect: { type: "bytes", hex: hashHex },
  },
  {
    label: "m-address",
    destination: m1003,
    asset: ctest,
    amount: "20.0000000",
    expect: { type: "u64", value: "1003" },
  },
  {
    label: "m-address+memo",
    destination: m1004,
    asset: Asset.native(),
    amount: "2.0000000",
    memo: Memo.id("55"),
    expect: { type: "u64", value: "1004" },
  },
  { label: "no-memo", destination: admin.publicKey(), asset: Asset.native(), amount: "3.0000000", expect: null },
];

const done = (readState().classicPayments ?? {}) as Record<string, { hash: string; ledger: number }>;
for (const c of cases) {
  if (done[c.label]) {
    console.log(`${c.label.padEnd(15)} already sent tx=${done[c.label]?.hash}`);
    continue;
  }
  const r = await submit(
    sender,
    [Operation.payment({ destination: c.destination, asset: c.asset, amount: c.amount })],
    c.memo ? { memo: c.memo } : {},
  );
  done[c.label] = { hash: r.hash, ledger: r.ledger };
  saveState({ classicPayments: done });
  console.log(`${c.label.padEnd(15)} tx=${r.hash} ledger=${r.ledger}`);
}

// Fetch inbound transfer events to the admin G… and compare to expectations.
const startLedger = Math.min(...Object.values(done).map((d) => d.ledger));
const filters = [{ type: "contract" as const, topics: [[symB64("transfer"), "*", addrB64(admin.publicKey()), "**"]] }];
const raw = await server._getEvents({ filters, startLedger, limit: 100 });
writeFixture("p0-t08-getEvents-raw", { request: { filters, startLedger, limit: 100 }, response: raw });
const decoded = (await fetchEvents(filters, startLedger)).events.map(decodeTokenEvent);
writeFixture("p0-t08-decoded", decoded);

const results = cases.map((c) => {
  const d = decoded.find((x) => x.txHash === done[c.label]?.hash);
  return {
    label: c.label,
    to: d?.to,
    toIsBaseG: d?.to === admin.publicKey(),
    dataShape: d?.dataShape,
    expected: c.expect,
    got: d?.toMuxedId ?? null,
    ok: d !== undefined && toJson(d.toMuxedId ?? null) === toJson(c.expect),
  };
});
const summary = { destination: admin.publicKey(), m1003, m1004, results, allOk: results.every((r) => r.ok) };
writeFixture("p0-t08-summary", summary);
console.log(toJson(summary));
if (!summary.allOk) process.exitCode = 1;
