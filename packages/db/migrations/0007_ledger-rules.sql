-- Ledger rules the database enforces itself (ledger-and-reconciliation.md §1 and §4, ADR-0007):
-- entries balance, entries are complete, and nothing in the ledger ever changes.

-- Balance and completeness, checked at COMMIT because the postings of one entry arrive one by one.
-- posting_count matters as much as the zero sum: without it, someone could add a second balanced
-- pair of postings to an old entry and so change history without any UPDATE.
CREATE FUNCTION public.assert_entry_balanced() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
DECLARE
  entry_id uuid;
  expected integer;
  actual integer;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    entry_id := NEW.id;
  ELSE
    entry_id := NEW.journal_entry_id;
  END IF;

  SELECT posting_count INTO expected FROM public.journal_entries WHERE id = entry_id;
  SELECT count(*) INTO actual FROM public.ledger_postings WHERE journal_entry_id = entry_id;
  IF expected IS NULL OR actual <> expected THEN
    RAISE EXCEPTION 'journal entry % must have exactly % posting(s) but has %', entry_id, expected, actual
      USING ERRCODE = 'check_violation', CONSTRAINT = 'postings_complete';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.ledger_postings
    WHERE journal_entry_id = entry_id
    GROUP BY asset_id
    HAVING sum(amount) <> 0
  ) THEN
    RAISE EXCEPTION 'journal entry % does not balance', entry_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'postings_balanced';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER postings_balanced
  AFTER INSERT ON ledger_postings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.assert_entry_balanced();
--> statement-breakpoint
-- Also on the entry itself, so an entry without any postings is refused.
CREATE CONSTRAINT TRIGGER entry_balanced
  AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.assert_entry_balanced();
--> statement-breakpoint

-- Immutability for everyone, including the table owner. Services have no UPDATE, DELETE or TRUNCATE
-- privilege in the first place; this second lock covers migrations and manual SQL.
CREATE FUNCTION public.raise_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: rows are immutable, write a correcting entry instead',
    TG_OP, TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_accounts_immutable BEFORE UPDATE OR DELETE ON ledger_accounts
  FOR EACH ROW EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint
CREATE TRIGGER ledger_accounts_no_truncate BEFORE TRUNCATE ON ledger_accounts
  FOR EACH STATEMENT EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint
CREATE TRIGGER journal_entries_immutable BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint
CREATE TRIGGER journal_entries_no_truncate BEFORE TRUNCATE ON journal_entries
  FOR EACH STATEMENT EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint
CREATE TRIGGER ledger_postings_immutable BEFORE UPDATE OR DELETE ON ledger_postings
  FOR EACH ROW EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint
CREATE TRIGGER ledger_postings_no_truncate BEFORE TRUNCATE ON ledger_postings
  FOR EACH STATEMENT EXECUTE FUNCTION public.raise_immutable();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.assert_entry_balanced(), public.raise_immutable() FROM PUBLIC;
--> statement-breakpoint

ALTER TABLE ledger_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ledger_accounts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ledger_accounts
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint
ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE journal_entries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON journal_entries
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint
ALTER TABLE ledger_postings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ledger_postings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON ledger_postings
  USING (org_id = app_current_org_id() AND environment = app_current_environment())
  WITH CHECK (org_id = app_current_org_id() AND environment = app_current_environment());
--> statement-breakpoint

-- Only the indexer and worker post. The API reads.
GRANT SELECT ON ledger_accounts, journal_entries, ledger_postings
  TO centrava_app, centrava_system, centrava_readonly;
--> statement-breakpoint
GRANT INSERT ON ledger_accounts, journal_entries, ledger_postings TO centrava_system;
