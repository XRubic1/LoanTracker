-- Per broker over every client of every team: when any of its invoices last changed and whether it has an open balance.
-- The all-teams scoring uses it to score only the brokers whose figures can have moved, instead of every broker each run.
-- Service role only. Safe to run again.
CREATE OR REPLACE FUNCTION public.broker_scoring_state()
RETURNS TABLE (broker_key text, changed_at timestamptz, has_open boolean)
LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT u.broker_key, max(u.changed_at) AS changed_at, bool_or(u.open) AS has_open
  FROM (
    SELECT i.broker_key, i.refreshed_at AS changed_at, i.balance > 0 AS open FROM public.broker_credit_invoices i
    UNION ALL
    SELECT a.broker_key, a.last_synced_at AS changed_at, true AS open FROM public.aging_invoices a
  ) u
  GROUP BY u.broker_key;
$$;

REVOKE ALL ON FUNCTION public.broker_scoring_state() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.broker_scoring_state() TO service_role;
