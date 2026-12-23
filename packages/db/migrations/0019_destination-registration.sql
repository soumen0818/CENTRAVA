-- Destination registration by the API (P5-T08, data-model.md §4.2, indexer-and-processing.md §2).
--
-- 1. The API stores a destination under the network epoch the indexer reads (a testnet reset moves
--    a network to a new epoch). It may read which epochs exist, and nothing else of indexer_streams.
GRANT SELECT (network, network_epoch) ON indexer_streams TO centrava_app;
--> statement-breakpoint

-- 2. The event topic of a base address: the base64 XDR of the address as an SCVal, exactly as
--    `chain_events.topics_xdr` stores it and as @centrava/stellar's addressTopic() computes it
--    (a test keeps the two equal). Strkey: base32 of version byte, 32-byte key, 2-byte checksum;
--    the address format was checked when the destination was stored (destinations_address_check),
--    so the checksum is not needed here.
CREATE FUNCTION public.stellar_address_topic(p_address text) RETURNS text
  LANGUAGE plpgsql
  IMMUTABLE
  STRICT
  PARALLEL SAFE
  SET search_path = pg_catalog
AS $$
DECLARE
  alphabet constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  buffer bigint := 0;
  buffered integer := 0;
  raw bytea := ''::bytea;
  position integer;
BEGIN
  IF p_address !~ '^[CG][A-Z2-7]{55}$' THEN
    RAISE EXCEPTION 'not a base address (C… or G…)' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOR position IN 1..56 LOOP
    buffer := (buffer << 5) | (strpos(alphabet, substr(p_address, position, 1)) - 1);
    buffered := buffered + 5;
    IF buffered >= 8 THEN
      buffered := buffered - 8;
      raw := raw || set_byte('\x00'::bytea, 0, ((buffer >> buffered) & 255)::integer);
      buffer := buffer & ((1::bigint << buffered) - 1);
    END IF;
  END LOOP;
  -- raw: version byte, 32-byte key, checksum (35 bytes). SCVal type 18 = address; then the
  -- ScAddress type: 1 = contract (its ID), 0 = account (key type 0 = ed25519, then the key).
  IF get_byte(raw, 0) = 16 THEN
    RETURN encode('\x0000001200000001'::bytea || substring(raw FROM 2 FOR 32), 'base64');
  ELSIF get_byte(raw, 0) = 48 THEN
    RETURN encode('\x000000120000000000000000'::bytea || substring(raw FROM 2 FOR 32), 'base64');
  END IF;
  RAISE EXCEPTION 'unexpected strkey version byte' USING ERRCODE = 'invalid_parameter_value';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.stellar_address_topic(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.stellar_address_topic(text) TO centrava_system, centrava_readonly;
--> statement-breakpoint

-- 3. Catch-up replay after registration (verification log O15). A transfer between an existing
--    destination A and a new destination D that the processor handled *before* D was stored was
--    booked for A only; the indexer's catch-up re-reads the ledgers but keeps the stored event.
--    Right after D commits, the API calls this function: when stored events from D's first ledger
--    on name D's address, it records a replay of [watch_from_ledger, last such ledger] for D, which
--    the processor then carries out (replay.ts), and returns it (no row: none was needed). Replays are idempotent, so including events that
--    were still pending is harmless.
--
--    centrava_app may not read chain_events or write replay_requests (migration 0005), so this runs
--    as the owner (SECURITY DEFINER) and trusts nothing from the caller but two IDs:
--    - the destination must belong to the caller's tenant context (checked explicitly, so it also
--      holds for an owner that bypasses row-level security);
--    - it must have been registered in the last 15 minutes and have no replay yet, so the function
--      cannot be used to queue replays at will;
--    - the topic is derived here from the stored address, and the range from stored data.
--    The caller writes the audit entry (indexer.replay_requested) in the same transaction.
CREATE FUNCTION public.request_destination_catch_up_replay(
  p_destination_id uuid,
  p_replay_id uuid,
  p_requested_by uuid
) RETURNS TABLE (replay_id uuid, ledger_from integer, ledger_to integer)
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  destination record;
  topic text;
  last_ledger integer;
BEGIN
  SELECT d.id, d.network, d.network_epoch, d.address, d.watch_from_ledger, d.created_at
    INTO destination
    FROM public.destinations d
   WHERE d.id = p_destination_id
     AND d.org_id = public.app_current_org_id()
     AND d.environment = public.app_current_environment()
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'destination not found in the current tenant' USING ERRCODE = 'no_data_found';
  END IF;
  IF destination.created_at < now() - interval '15 minutes' THEN
    RAISE EXCEPTION 'catch-up replays are requested only right after registration'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF destination.watch_from_ledger IS NULL
     OR EXISTS (SELECT 1 FROM public.replay_requests r WHERE r.destination_id = destination.id) THEN
    RETURN;
  END IF;

  topic := public.stellar_address_topic(destination.address);
  SELECT max(e.ledger) INTO last_ledger
    FROM public.chain_events e
   WHERE e.network = destination.network
     AND e.network_epoch = destination.network_epoch
     AND e.ledger >= destination.watch_from_ledger
     AND topic = ANY (e.topics_xdr);
  IF last_ledger IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.replay_requests
    (id, network, network_epoch, ledger_from, ledger_to, destination_id, requested_by, reason)
  VALUES
    (p_replay_id, destination.network, destination.network_epoch, destination.watch_from_ledger, last_ledger,
     destination.id, p_requested_by,
     'catch-up after registration: events stored before the destination existed (O15)');
  replay_id := p_replay_id;
  ledger_from := destination.watch_from_ledger;
  ledger_to := last_ledger;
  RETURN NEXT;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.request_destination_catch_up_replay(uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.request_destination_catch_up_replay(uuid, uuid, uuid) TO centrava_app;
