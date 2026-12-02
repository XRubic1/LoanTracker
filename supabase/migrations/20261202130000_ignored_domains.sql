-- Batches page: domains ignored for every broker, such as a payment service whose address is on many brokers'
-- rate confirmations. They are left out wherever domains are read, so they are never learned, approved or flagged.
-- Shared by every provisioned team, like broker_facts. Not for AAA Fuel or outside sign-ups. Safe to run again.

CREATE TABLE IF NOT EXISTS public.ignored_domains (
  domain TEXT PRIMARY KEY CHECK (char_length(domain) BETWEEN 3 AND 253 AND domain = lower(domain)),
  note TEXT CHECK (char_length(note) <= 200),
  added_by TEXT,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Who added it comes from the sign-in, whatever the browser sends.
CREATE OR REPLACE FUNCTION public.ignored_domains_stamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.added_by := lower(coalesce(auth.jwt() ->> 'email', ''));
  NEW.added_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ignored_domains_stamp ON public.ignored_domains;
CREATE TRIGGER ignored_domains_stamp
  BEFORE INSERT ON public.ignored_domains
  FOR EACH ROW EXECUTE FUNCTION public.ignored_domains_stamp();

ALTER TABLE public.ignored_domains ENABLE ROW LEVEL SECURITY;

-- Added and removed from the app; never changed in place.
REVOKE ALL ON public.ignored_domains FROM anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.ignored_domains TO authenticated;

DO $$
DECLARE
  team CONSTANT TEXT :=
    'NOT public.is_aaa_fuel_user() AND (public.is_platform_admin() OR public.effective_owner_id() IN (SELECT public.provisioned_owner_ids()))';
BEGIN
  DROP POLICY IF EXISTS ignored_domains_team ON public.ignored_domains;
  EXECUTE format(
    'CREATE POLICY ignored_domains_team ON public.ignored_domains FOR ALL TO authenticated USING (%s) WITH CHECK (%s)',
    team,
    team
  );
END;
$$;

-- The first one: a payment service that shows on many brokers' rate confirmations. Remove it on the Brokers tab if wrong.
INSERT INTO public.ignored_domains (domain, note) VALUES ('triumphpay.com', 'Payment service on many brokers'' rate confirmations')
ON CONFLICT (domain) DO NOTHING;
