-- Makes loading brokers much lighter on the database. Safe to run again. Run it at a quiet time.

-- 1. The team rule on the broker tables asked "who is signed in" again for every row read. Wrapped in SELECT it is
--    asked once per request. Only policies with exactly the same rule as the FactorSoft table's are rewritten.
DO $$
DECLARE
  old_rule TEXT;
  rule CONSTANT TEXT :=
    'NOT (SELECT public.is_aaa_fuel_user()) AND ((SELECT public.is_platform_admin()) OR (SELECT public.effective_owner_id()) IN (SELECT public.provisioned_owner_ids()))';
  p RECORD;
BEGIN
  SELECT qual INTO old_rule FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'broker_factorsoft' AND policyname = 'broker_factorsoft_team_read';
  FOR p IN
    SELECT tablename, policyname, with_check FROM pg_policies
    WHERE schemaname = 'public' AND qual = old_rule AND (with_check IS NULL OR with_check = old_rule)
  LOOP
    IF p.with_check IS NULL THEN
      EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)', p.policyname, p.tablename, rule);
    ELSE
      EXECUTE format('ALTER POLICY %I ON public.%I USING (%s) WITH CHECK (%s)', p.policyname, p.tablename, rule, rule);
    END IF;
  END LOOP;
END;
$$;

-- 2. A batch looks its brokers up by name.
CREATE INDEX IF NOT EXISTS broker_factorsoft_name_idx ON public.broker_factorsoft (broker_name);

-- 3. Open balances were added up over every invoice again for each page of the answer. They are now added up once
--    every 30 minutes and read from the saved result.
CREATE MATERIALIZED VIEW IF NOT EXISTS public.broker_open_balance_totals AS
  SELECT broker_key, max(broker_name) AS broker_name, sum(balance) AS balance, count(*) AS invoices
  FROM public.broker_credit_invoices
  WHERE balance > 0
  GROUP BY broker_key;

-- Needed to refresh without blocking readers.
CREATE UNIQUE INDEX IF NOT EXISTS broker_open_balance_totals_key ON public.broker_open_balance_totals (broker_key);

-- A saved result has no row rules of its own: only the server function may read it.
REVOKE ALL ON public.broker_open_balance_totals FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.broker_open_balances()
RETURNS TABLE (broker_name TEXT, balance NUMERIC, invoices BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT broker_name, balance, invoices FROM public.broker_open_balance_totals;
$$;

REVOKE ALL ON FUNCTION public.broker_open_balances() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.broker_open_balances() TO service_role;

SELECT cron.schedule(
  'broker-open-balances',
  '*/30 * * * *',
  'REFRESH MATERIALIZED VIEW CONCURRENTLY public.broker_open_balance_totals'
);
