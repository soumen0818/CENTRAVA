// Fills a test database with the history of a busy business, for the performance checks (P10-T02):
// customers with a deposit address and a ledger account each, and past deposits with everything the
// processor writes for one (chain event, journal entry with its postings, webhook event, delivery).
//
// Written as set-based SQL by the superuser with triggers and foreign keys switched off for the
// session: 100,000 deposits take seconds instead of many minutes. The rows have the shape and size of
// real ones, but the addresses are fakes. For throw-away databases only.
import type pg from "pg";

export interface VolumeOptions {
  readonly orgId: string;
  readonly network: string;
  /** An active destination that accepts the asset, and a verified asset. */
  readonly destinationId: string;
  readonly assetId: string;
  readonly streamId: string;
  readonly customers: number;
  readonly deposits: number;
  /** Ledger of the last past deposit; there are ten in each ledger. Keep ranges of two calls apart. */
  readonly lastLedger: number;
  /** Routing IDs are `firstRoutingId + 1 … + customers`, in the order of the customers. */
  readonly firstRoutingId: number;
}

/** One in fifty past deposits could not be attributed; the open exceptions of the last 200 are there too. */
const UNMATCHED_EVERY = 50;

export async function loadVolume(pool: pg.Pool, options: VolumeOptions): Promise<void> {
  const { orgId, network, destinationId, assetId, streamId, customers, deposits, lastLedger, firstRoutingId } = options;
  const client = await pool.connect();
  const run = (sql: string, values: unknown[] = []) => client.query(sql, values);
  try {
    await run("begin");
    await run("set local session_replication_role = replica"); // no triggers, no foreign key checks
    await run("set local synchronous_commit = off");
    await run(
      `create temp table v_customer on commit drop as
       select n, uuidv7(make_interval(secs => -90 * 86400 - ($1::int - n))) as id, uuidv7() as address_id, uuidv7() as account_id
       from generate_series(1, $1::int) n`,
      [customers],
    );
    await run("create unique index on v_customer (n)");
    await run(
      `insert into customers (id, org_id, environment, external_ref, display_name)
       select id, $1, 'testnet', 'user_' || n, 'Customer ' || n from v_customer`,
      [orgId],
    );
    await run(
      `insert into deposit_addresses
         (id, org_id, environment, customer_id, destination_id, strategy, routing_id, encoded_address, encoding_version)
       select address_id, $1, 'testnet', id, $2, 'stellar.muxed_contract', $3::bigint + n,
              'W' || rpad(upper(translate(md5($1::uuid::text || n) || md5(n || $1::uuid::text), '0189', 'GHIJ')), 68, 'A'), 1
       from v_customer`,
      [orgId, destinationId, firstRoutingId],
    );
    await run(
      `insert into ledger_accounts (id, org_id, environment, asset_id, type, customer_id, normal_balance)
       select account_id, $1, 'testnet', $2, 'customer_liability', id, 'credit' from v_customer`,
      [orgId, assetId],
    );
    const account = async (type: string, normal: string) => {
      const { rows } = await run(
        `insert into ledger_accounts (id, org_id, environment, asset_id, type, destination_id, normal_balance)
         values (uuidv7(), $1, 'testnet', $2, $3, $4, $5) returning id`,
        [orgId, assetId, type, destinationId, normal],
      );
      return rows[0].id as string;
    };
    const holdings = await account("vault_holdings", "debit");
    const suspense = await account("suspense", "credit");

    // Spread over the last 60 days; IDs grow with time, as UUIDv7 IDs do.
    await run(
      `create temp table v_deposit on commit drop as
       select d.n, ago, now() - ago as at, uuidv7(-ago) as id, uuidv7(-ago) as event_id, uuidv7(-ago) as entry_id,
              uuidv7(-ago) as outbox_id, uuidv7(-ago) as debit_id, uuidv7(-ago + interval '1 ms') as credit_id,
              $2::int - ($1::int - d.n) / 10 as ledger, (d.n % 10) + 1 as tx,
              1000000000::numeric + d.n as amount,
              d.n % ${UNMATCHED_EVERY} = 0 as unmatched, c.id as customer_id, c.address_id, c.account_id,
              $3::bigint + c.n as routing_id
       from generate_series(1, $1::int) d(n)
       cross join lateral (select make_interval(secs => 60.0 * 86400 * ($1::int - d.n + 1) / $1::int) as ago) t
       -- A few customers pay often, most rarely.
       join v_customer c on c.n = 1 + floor($4::int * power((abs(hashint4(d.n)::bigint) % 100000) / 100000.0, 3))::int`,
      [deposits, lastLedger, firstRoutingId, customers],
    );
    await run(
      `insert into chain_events
         (id, network, stream_id, event_id, ledger, ledger_closed_at, tx_hash, operation_index, event_index, contract_id,
          event_type, topics_xdr, value_xdr, processing_status, decoder_version, processed_at, ingested_at)
       select v.event_id, $1::network, $2, lpad((v.ledger::bigint * 4294967296 + v.tx * 4096)::text, 19, '0') || '-0000000000',
              v.ledger, v.at, md5(v.ledger || ':' || v.tx) || md5(v.tx || ':' || v.ledger), 0, 0, a.contract_id, 'contract',
              array['AAAADwAAAAh0cmFuc2Zlcg==', repeat('A', 60), repeat('B', 60), repeat('C', 80)], repeat('D', 120),
              'processed', 1, v.at, v.at
       from v_deposit v, assets a where a.id = $3`,
      [network, streamId, assetId],
    );
    await run(
      `insert into deposits
         (id, org_id, environment, network, destination_id, chain_event_id, tx_hash, operation_index, event_index, ledger_seq,
          ledger_closed_at, asset_id, amount, chain_status, posting_status, reconciliation_status, journal_entry_id,
          decoder_version, created_at, deposit_address_id, customer_id, from_address, to_address, routing_kind, routing_value,
          attribution_status, unmatched_reason)
       select v.id, $1, 'testnet', $2::network, $3, v.event_id, md5(v.ledger || ':' || v.tx) || md5(v.tx || ':' || v.ledger), 0, 0,
              v.ledger, v.at, $4, v.amount, 'confirmed', 'posted', 'unreconciled', v.entry_id, 1, v.at,
              case when not unmatched then address_id end, case when not unmatched then customer_id end,
              'G' || repeat('A', 55), d.address, case when unmatched then 'none' else 'u64' end::routing_kind,
              case when not unmatched then routing_id::text end,
              case when unmatched then 'unmatched' else 'attributed' end::attribution_status,
              case when unmatched then 'no_routing_id' end::unmatched_reason
       from v_deposit v, destinations d where d.id = $3`,
      [orgId, network, destinationId, assetId],
    );
    await run(
      `insert into journal_entries
         (id, org_id, environment, type, source_type, source_id, ledger_seq, posting_count, actor_type, created_at)
       select entry_id, $1, 'testnet', case when unmatched then 'deposit_suspense' else 'deposit_credit' end::journal_entry_type,
              'deposit', id, ledger, 2, 'system', at from v_deposit`,
      [orgId],
    );
    await run(
      `insert into ledger_postings (id, org_id, environment, journal_entry_id, account_id, asset_id, amount, ledger_seq)
       select debit_id, $1::uuid, 'testnet'::environment, entry_id, $2::uuid, $4::uuid, amount, ledger from v_deposit
       union all
       select credit_id, $1::uuid, 'testnet'::environment, entry_id, case when unmatched then $3::uuid else account_id end,
              $4::uuid, -amount, ledger from v_deposit`,
      [orgId, holdings, suspense, assetId],
    );
    await run(
      `insert into outbox_events (id, org_id, environment, type, event_key, api_version, payload, created_at)
       select outbox_id, $1, 'testnet', t.type, t.type || ':' || id, '2026-12-01',
              jsonb_build_object('object', jsonb_build_object('id', id, 'object', 'deposit', 'amount', amount::text,
                'transaction_hash', repeat('a', 64), 'from', repeat('G', 56), 'to', repeat('C', 56), 'filler', repeat('x', 500))), at
       from v_deposit, lateral (select case when unmatched then 'deposit.unmatched' else 'deposit.credited' end as type) t`,
      [orgId],
    );
    await run(
      `insert into exceptions (id, org_id, environment, type, severity, status, subject_type, subject_id, title, dedupe_key, opened_at,
                               resolved_at, resolution_note)
       select uuidv7(-ago), $1, 'testnet', 'unmatched_deposit', 'warning',
              case when n > $2::int - 200 * ${UNMATCHED_EVERY} then 'open' else 'dismissed' end::exception_status,
              'deposit', id, 'A deposit could not be attributed', 'unmatched_deposit:' || id, at,
              case when n <= $2::int - 200 * ${UNMATCHED_EVERY} then at end,
              case when n <= $2::int - 200 * ${UNMATCHED_EVERY} then 'Seen' end
       from v_deposit where unmatched`,
      [orgId, deposits],
    );
    // One endpoint that received every event.
    const endpointId = (
      await run(
        `insert into webhook_endpoints (id, org_id, environment, url, event_types, status, secret_ciphertext, created_by)
         values (uuidv7(), $1, 'testnet', 'https://example.test/webhooks', array['*'], 'disabled', '\\x00', uuidv7())
         returning id`,
        [orgId],
      )
    ).rows[0].id as string;
    await run(
      `insert into webhook_deliveries (id, org_id, environment, event_id, endpoint_id, status, attempt_count, created_at)
       select uuidv7(-ago), $1, 'testnet', outbox_id, $2, 'succeeded', 1, at from v_deposit`,
      [orgId, endpointId],
    );
    await run("commit");
    // What autovacuum does in a real database after such a load.
    await run("vacuum analyze");
  } catch (error) {
    await run("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
