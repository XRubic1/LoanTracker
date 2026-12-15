-- Open balance per broker over every client of every team: what is still unpaid on the invoices kept in broker_credit_invoices.
-- Used by the Brokers page; read through the aging-invoices function with the service role only. Safe to run again.
CREATE OR REPLACE FUNCTION public.broker_open_balances()
RETURNS TABLE (broker_name TEXT, balance NUMERIC, invoices BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT max(broker_name), sum(balance), count(*)
  FROM public.broker_credit_invoices
  WHERE balance > 0
  GROUP BY broker_key;
$$;

REVOKE ALL ON FUNCTION public.broker_open_balances() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.broker_open_balances() TO service_role;
