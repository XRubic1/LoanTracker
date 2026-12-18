-- Speed-up found by the Supabase audit of 2026-12-18. Safe to run again. Changes no data and no who-can-see-what.
--
-- 1. RLS: a policy that calls auth.uid(), effective_owner_id(), is_platform_admin() and the like directly is evaluated once per
--    row. Written as (select fn()) it is evaluated once per query. All these functions are STABLE and take no arguments, so the
--    result is the same; only the number of times it is worked out changes. The text of each live policy is rewritten in place
--    (ALTER POLICY keeps its roles and command); one that is already wrapped is left alone.
-- 2. Realtime: the app subscribes to aaa_payments only. The other tables in the publication were still being decoded for every
--    change, and REPLICA IDENTITY FULL wrote the whole old row to the log on every update. Both are undone for them.
-- 3. Indexes: the sort the worksheet load uses, and the foreign keys the advisor lists without one.
--
-- Undo for 2: ALTER PUBLICATION supabase_realtime ADD TABLE public.<t>; ALTER TABLE public.<t> REPLICA IDENTITY FULL;
-- Undo for 1 is not needed (same behaviour); undo for 3: DROP INDEX the names below.

-- 1. RLS policies
DO $$
DECLARE
  pol RECORD;
  fns CONSTANT TEXT := '(?<!SELECT )(?<![\w.])(auth\.uid|auth\.jwt|auth\.role|effective_owner_id|is_platform_admin|is_aaa_fuel_user|tenant_writes_allowed|is_collector|current_user_email)\(\)';
  nq TEXT;
  nw TEXT;
  stmt TEXT;
BEGIN
  FOR pol IN SELECT schemaname, tablename, policyname, qual, with_check FROM pg_policies WHERE schemaname = 'public' LOOP
    nq := CASE WHEN pol.qual IS NULL THEN NULL ELSE regexp_replace(pol.qual, fns, '(select \1())', 'g') END;
    nw := CASE WHEN pol.with_check IS NULL THEN NULL ELSE regexp_replace(pol.with_check, fns, '(select \1())', 'g') END;
    IF nq IS NOT DISTINCT FROM pol.qual AND nw IS NOT DISTINCT FROM pol.with_check THEN CONTINUE; END IF;
    stmt := format('ALTER POLICY %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
    IF nq IS NOT NULL THEN stmt := stmt || ' USING (' || nq || ')'; END IF;
    IF nw IS NOT NULL THEN stmt := stmt || ' WITH CHECK (' || nw || ')'; END IF;
    EXECUTE stmt;
  END LOOP;
END;
$$;

-- 2. Realtime: keep aaa_payments (the only live subscription in the app); drop the rest.
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['client_insurance', 'insurance_verification', 'clients', 'worksheet_entries', 'companies', 'aaa_dues', 'loans', 'reserves'] LOOP
    IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class WHERE oid = format('public.%I', t)::regclass AND relreplident = 'f') THEN
      EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY DEFAULT', t);
    END IF;
  END LOOP;
END;
$$;

-- 3. Indexes (these tables are small, so a plain CREATE INDEX is quick)
CREATE INDEX IF NOT EXISTS idx_worksheet_entries_owner_date ON public.worksheet_entries (owner_id, work_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_worksheet_entries_client_id ON public.worksheet_entries (client_id);
CREATE INDEX IF NOT EXISTS idx_bs_suggestions_reviewed_by ON public.brokersnapshot_cancellation_suggestions (reviewed_by);
CREATE INDEX IF NOT EXISTS idx_bs_suggestions_sync_run_id ON public.brokersnapshot_cancellation_suggestions (sync_run_id);
CREATE INDEX IF NOT EXISTS idx_companies_created_by ON public.companies (created_by);
CREATE INDEX IF NOT EXISTS idx_company_invites_claimed_by ON public.company_invites (claimed_by);
CREATE INDEX IF NOT EXISTS idx_portal_upload_accounts_client_id ON public.portal_upload_accounts (client_id);
CREATE INDEX IF NOT EXISTS idx_portal_upload_log_account_id ON public.portal_upload_log (account_id);

ANALYZE public.worksheet_entries;
