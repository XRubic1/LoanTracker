-- Batches page, Rate con profile: how often the reader gets what it needs out of a rate confirmation. One row
-- per invoice with only yes/no answers (no text of any page), so reading an invoice again replaces its row and
-- the rate follows how the reader is doing now. Shared by every provisioned team, like broker_facts.
-- Not for AAA Fuel or outside sign-ups. Safe to run again.

CREATE TABLE IF NOT EXISTS public.rate_con_extractions (
  account_id BIGINT NOT NULL,
  invoice_key BIGINT NOT NULL,
  broker_key TEXT NOT NULL CHECK (char_length(broker_key) BETWEEN 1 AND 200),
  broker_name TEXT NOT NULL CHECK (char_length(broker_name) BETWEEN 1 AND 200),
  text_found BOOLEAN NOT NULL DEFAULT false,
  got_amount BOOLEAN NOT NULL DEFAULT false,
  got_load BOOLEAN NOT NULL DEFAULT false,
  got_pickup BOOLEAN NOT NULL DEFAULT false,
  got_delivery BOOLEAN NOT NULL DEFAULT false,
  got_broker BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, invoice_key)
);

CREATE INDEX IF NOT EXISTS rate_con_extractions_broker_idx ON public.rate_con_extractions (broker_key);

CREATE OR REPLACE FUNCTION public.rate_con_extractions_stamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.read_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS rate_con_extractions_stamp ON public.rate_con_extractions;
CREATE TRIGGER rate_con_extractions_stamp
  BEFORE INSERT OR UPDATE ON public.rate_con_extractions
  FOR EACH ROW EXECUTE FUNCTION public.rate_con_extractions_stamp();

-- The counts per broker: a few hundred rows however many invoices were read, so the page never downloads them all.
-- security_invoker keeps the table's row rules in force.
CREATE OR REPLACE VIEW public.rate_con_extraction_summary WITH (security_invoker = true) AS
SELECT
  broker_key,
  count(*) AS invoices,
  count(*) FILTER (WHERE text_found) AS text_found,
  count(*) FILTER (WHERE got_amount) AS got_amount,
  count(*) FILTER (WHERE got_load) AS got_load,
  count(*) FILTER (WHERE got_pickup) AS got_pickup,
  count(*) FILTER (WHERE got_delivery) AS got_delivery,
  count(*) FILTER (WHERE got_broker) AS got_broker,
  count(*) FILTER (WHERE text_found AND got_amount AND got_load AND got_pickup AND got_delivery) AS complete
FROM public.rate_con_extractions
GROUP BY broker_key;

ALTER TABLE public.rate_con_extractions ENABLE ROW LEVEL SECURITY;

-- No deleting from the app.
REVOKE ALL ON public.rate_con_extractions, public.rate_con_extraction_summary FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.rate_con_extractions TO authenticated;
GRANT SELECT ON public.rate_con_extraction_summary TO authenticated;

DO $$
DECLARE
  team CONSTANT TEXT :=
    'NOT public.is_aaa_fuel_user() AND (public.is_platform_admin() OR public.effective_owner_id() IN (SELECT public.provisioned_owner_ids()))';
BEGIN
  DROP POLICY IF EXISTS rate_con_extractions_team ON public.rate_con_extractions;
  EXECUTE format(
    'CREATE POLICY rate_con_extractions_team ON public.rate_con_extractions FOR ALL TO authenticated USING (%s) WITH CHECK (%s)',
    team,
    team
  );
END;
$$;
