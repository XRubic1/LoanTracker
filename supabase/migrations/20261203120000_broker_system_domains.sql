-- Batches page: the email domains the portal's broker search holds for each broker, pulled once and kept,
-- so a rate con that shows none of them can be flagged without anyone saving each domain by hand.
-- Shared by every provisioned team, like broker_directory. Not for AAA Fuel or outside sign-ups. Safe to run
-- again.

CREATE TABLE IF NOT EXISTS public.broker_system_domains (
  broker_key TEXT PRIMARY KEY CHECK (char_length(broker_key) BETWEEN 1 AND 200),
  broker_name TEXT NOT NULL CHECK (char_length(broker_name) BETWEEN 1 AND 200),
  -- Empty when the portal holds no business address for the broker.
  domains TEXT[] NOT NULL DEFAULT '{}',
  -- The addresses as the portal holds them, shown on the Brokers tab.
  emails TEXT[] NOT NULL DEFAULT '{}',
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.broker_system_domains ADD COLUMN IF NOT EXISTS emails TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.broker_system_domains ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.broker_system_domains FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.broker_system_domains TO authenticated;

DO $$
DECLARE
  team CONSTANT TEXT :=
    'NOT public.is_aaa_fuel_user() AND (public.is_platform_admin() OR public.effective_owner_id() IN (SELECT public.provisioned_owner_ids()))';
BEGIN
  DROP POLICY IF EXISTS broker_system_domains_team ON public.broker_system_domains;
  EXECUTE format('CREATE POLICY broker_system_domains_team ON public.broker_system_domains FOR ALL TO authenticated USING (%s) WITH CHECK (%s)', team, team);
END;
$$;
