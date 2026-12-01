-- Batches page: how many pages each carrier's own invoice runs to, so the pages after it are read as the
-- rate con. Shared by every provisioned team, like rate_con_rules. Not for AAA Fuel or outside sign-ups.
-- Safe to run again.

CREATE TABLE IF NOT EXISTS public.carrier_invoice_pages (
  carrier_key TEXT PRIMARY KEY CHECK (char_length(carrier_key) BETWEEN 1 AND 200),
  carrier_name TEXT NOT NULL CHECK (char_length(carrier_name) BETWEEN 1 AND 200),
  pages SMALLINT NOT NULL CHECK (pages BETWEEN 1 AND 10),
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Who set it comes from the sign-in, whatever the browser sends.
CREATE OR REPLACE FUNCTION public.carrier_invoice_pages_stamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_by := lower(coalesce(auth.jwt() ->> 'email', ''));
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS carrier_invoice_pages_stamp ON public.carrier_invoice_pages;
CREATE TRIGGER carrier_invoice_pages_stamp
  BEFORE INSERT OR UPDATE ON public.carrier_invoice_pages
  FOR EACH ROW EXECUTE FUNCTION public.carrier_invoice_pages_stamp();

ALTER TABLE public.carrier_invoice_pages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.carrier_invoice_pages FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.carrier_invoice_pages TO authenticated;

DO $$
DECLARE
  team CONSTANT TEXT :=
    'NOT public.is_aaa_fuel_user() AND (public.is_platform_admin() OR public.effective_owner_id() IN (SELECT public.provisioned_owner_ids()))';
BEGIN
  DROP POLICY IF EXISTS carrier_invoice_pages_team ON public.carrier_invoice_pages;
  EXECUTE format('CREATE POLICY carrier_invoice_pages_team ON public.carrier_invoice_pages FOR ALL TO authenticated USING (%s) WITH CHECK (%s)', team, team);
END;
$$;
