-- When each client login was last synced, worked out by the database: one answer instead of the whole run log.
-- Safe to run again.
CREATE INDEX IF NOT EXISTS aging_sync_runs_ok_idx ON public.aging_sync_runs (account_id, finished_at DESC) WHERE status = 'ok';

CREATE OR REPLACE FUNCTION public.last_sync_times()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_object_agg(account_id, at), '{}'::jsonb)
  FROM (SELECT account_id, max(finished_at) AS at FROM public.aging_sync_runs WHERE status = 'ok' GROUP BY account_id) t;
$$;
-- Only the server functions call it.
REVOKE ALL ON FUNCTION public.last_sync_times() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.last_sync_times() TO service_role;

NOTIFY pgrst, 'reload schema';
