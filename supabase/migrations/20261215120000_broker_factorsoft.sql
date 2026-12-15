-- The full FactorSoft record of a broker (identity, all emails, credit limit, credit rating, warning, notes), kept
-- when a carrier's broker lookup or the MC Check reads it. The other carriers of a run reuse it and only ask
-- FactorSoft for their own aging; the Brokers page reads it. The edge functions write it (service role); signed-in
-- team members can read it. Notes have the office's logins removed before they are saved. Safe to run again.

CREATE TABLE IF NOT EXISTS public.broker_factorsoft (
  debtor_key BIGINT PRIMARY KEY,
  emails TEXT[] NOT NULL DEFAULT '{}',
  credit_limit NUMERIC NOT NULL DEFAULT 0,
  warning TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.broker_factorsoft ADD COLUMN IF NOT EXISTS broker_name TEXT NOT NULL DEFAULT '';
ALTER TABLE public.broker_factorsoft ADD COLUMN IF NOT EXISTS mc TEXT NOT NULL DEFAULT '';
ALTER TABLE public.broker_factorsoft ADD COLUMN IF NOT EXISTS dot TEXT NOT NULL DEFAULT '';
ALTER TABLE public.broker_factorsoft ADD COLUMN IF NOT EXISTS address TEXT NOT NULL DEFAULT '';
ALTER TABLE public.broker_factorsoft ADD COLUMN IF NOT EXISTS city TEXT NOT NULL DEFAULT '';
ALTER TABLE public.broker_factorsoft ADD COLUMN IF NOT EXISTS state TEXT NOT NULL DEFAULT '';
ALTER TABLE public.broker_factorsoft ADD COLUMN IF NOT EXISTS phones TEXT[] NOT NULL DEFAULT '{}';
-- The credit figures of the search row: rating, score, paydex, days to pay, invoice counts, rate date, no-buy.
ALTER TABLE public.broker_factorsoft ADD COLUMN IF NOT EXISTS credit JSONB;
ALTER TABLE public.broker_factorsoft ADD COLUMN IF NOT EXISTS credit_fetched_at TIMESTAMPTZ;

ALTER TABLE public.broker_factorsoft ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.broker_factorsoft FROM anon, authenticated;
GRANT SELECT ON public.broker_factorsoft TO authenticated;

DO $$
DECLARE
  team CONSTANT TEXT :=
    'NOT public.is_aaa_fuel_user() AND (public.is_platform_admin() OR public.effective_owner_id() IN (SELECT public.provisioned_owner_ids()))';
BEGIN
  DROP POLICY IF EXISTS broker_factorsoft_team_read ON public.broker_factorsoft;
  EXECUTE format('CREATE POLICY broker_factorsoft_team_read ON public.broker_factorsoft FOR SELECT TO authenticated USING (%s)', team);
END;
$$;
