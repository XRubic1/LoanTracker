-- Every broker that any client has invoices for (history or open), one row per key. The all-teams scoring reads this to work
-- through the brokers a batch at a time instead of loading every invoice of every team at once.
CREATE OR REPLACE FUNCTION public.broker_keys_all()
RETURNS TABLE (broker_key text, broker_name text)
LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT u.broker_key, min(u.broker_name) AS broker_name
  FROM (
    SELECT i.broker_key, i.broker_name FROM public.broker_credit_invoices i
    UNION ALL
    SELECT a.broker_key, a.broker_name FROM public.aging_invoices a
  ) u
  GROUP BY u.broker_key;
$$;

REVOKE ALL ON FUNCTION public.broker_keys_all() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.broker_keys_all() TO service_role;
