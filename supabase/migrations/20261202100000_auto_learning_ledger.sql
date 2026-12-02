-- Batches page, "Auto-learn": which invoices the hands-off learning has already read, so that "the next 10
-- per broker" and resuming a stopped run skip them. Keeps no page text: only what was found (the broker, whether
-- the rate confirmation could be read, and the domains it showed). Shared by every provisioned team, like
-- broker_facts. Not for AAA Fuel or outside sign-ups. Safe to run again.

CREATE TABLE IF NOT EXISTS public.broker_invoice_reads (
  account_id BIGINT NOT NULL,
  invoice_key BIGINT NOT NULL,
  invoice_no TEXT NOT NULL DEFAULT '' CHECK (char_length(invoice_no) <= 100),
  broker_key TEXT NOT NULL CHECK (char_length(broker_key) BETWEEN 1 AND 200),
  broker_name TEXT NOT NULL CHECK (char_length(broker_name) BETWEEN 1 AND 200),
  paid BOOLEAN NOT NULL DEFAULT false,
  readable BOOLEAN NOT NULL DEFAULT false,
  domains TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(domains) <= 50),
  batch_no BIGINT,
  read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_by TEXT,
  PRIMARY KEY (account_id, invoice_key)
);

CREATE INDEX IF NOT EXISTS broker_invoice_reads_broker_idx ON public.broker_invoice_reads (account_id, broker_key);

-- Who read it and when come from the sign-in, whatever the browser sends.
CREATE OR REPLACE FUNCTION public.broker_invoice_reads_stamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.read_by := lower(coalesce(auth.jwt() ->> 'email', ''));
  NEW.read_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS broker_invoice_reads_stamp ON public.broker_invoice_reads;
CREATE TRIGGER broker_invoice_reads_stamp
  BEFORE INSERT OR UPDATE ON public.broker_invoice_reads
  FOR EACH ROW EXECUTE FUNCTION public.broker_invoice_reads_stamp();

ALTER TABLE public.broker_invoice_reads ENABLE ROW LEVEL SECURITY;

-- No deleting from the app.
REVOKE ALL ON public.broker_invoice_reads FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.broker_invoice_reads TO authenticated;

DO $$
DECLARE
  team CONSTANT TEXT :=
    'NOT public.is_aaa_fuel_user() AND (public.is_platform_admin() OR public.effective_owner_id() IN (SELECT public.provisioned_owner_ids()))';
BEGIN
  DROP POLICY IF EXISTS broker_invoice_reads_team ON public.broker_invoice_reads;
  EXECUTE format(
    'CREATE POLICY broker_invoice_reads_team ON public.broker_invoice_reads FOR ALL TO authenticated USING (%s) WITH CHECK (%s)',
    team,
    team
  );
END;
$$;
