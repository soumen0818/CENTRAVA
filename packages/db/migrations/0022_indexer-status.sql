-- Indexer status for the API (P5-T11, `GET /v1/indexer/status`): how far the indexer has read a
-- network, whether it is halted, and how many stored events wait for the processor.
--
-- centrava_app may not read indexer_streams (except network and epoch), stream_watches or
-- chain_events (migrations 0005, 0014, 0019): per-stream rows show how many destination groups exist
-- and which events are stored. This function, run as the owner, returns one aggregate row per
-- network and nothing about any tenant or stream:
--   - network_epoch: the network's current epoch (the highest, as currentNetworkEpoch() picks);
--   - watched_streams: live streams of that epoch that watch at least one destination (a stream
--     that watches nothing reads nothing and can never be behind);
--   - status: the worst status among them (halted_reset > halted_gap > halted_error > paused >
--     running), null when none is watched;
--   - cursor_ledger: the slowest of them (null if one has not stored a page yet, or none is watched);
--   - pending_events: stored events of the epoch the processor has not handled yet;
--   - updated_at: when a watched stream last moved or changed status.
CREATE FUNCTION public.indexer_status(p_network public.network)
  RETURNS TABLE (
    network_epoch integer,
    watched_streams integer,
    status public.stream_status,
    cursor_ledger integer,
    pending_events bigint,
    updated_at timestamptz
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog
AS $$
  WITH epoch AS (
    SELECT coalesce(max(s.network_epoch), 1) AS value
      FROM public.indexer_streams s
     WHERE s.network = p_network
  ),
  watched AS (
    SELECT s.status, s.cursor_ledger, s.updated_at
      FROM public.indexer_streams s, epoch
     WHERE s.network = p_network
       AND s.network_epoch = epoch.value
       AND s.range_start IS NULL
       AND EXISTS (SELECT 1 FROM public.stream_watches w WHERE w.stream_id = s.id)
  )
  SELECT
    epoch.value,
    (SELECT count(*)::integer FROM watched),
    (SELECT w.status FROM watched w
      ORDER BY CASE w.status
        WHEN 'halted_reset' THEN 0 WHEN 'halted_gap' THEN 1 WHEN 'halted_error' THEN 2
        WHEN 'paused' THEN 3 ELSE 4 END
      LIMIT 1),
    (SELECT CASE WHEN bool_or(w.cursor_ledger IS NULL) THEN NULL ELSE min(w.cursor_ledger) END FROM watched w),
    (SELECT count(*) FROM public.chain_events e
      WHERE e.network = p_network AND e.network_epoch = epoch.value AND e.processing_status = 'pending'),
    (SELECT max(w.updated_at) FROM watched w)
  FROM epoch;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.indexer_status(public.network) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.indexer_status(public.network) TO centrava_app, centrava_readonly;
