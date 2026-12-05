-- Batches page, "Daily check": the result of checking each purchased batch's rate confirmations against the broker
-- domains in the system, and which 30-minute run has been claimed, so five people with the page open do not all
-- run the same check. Only problems and counts are kept, no text of any page. Shared by every provisioned team,
-- like broker_facts. Not for AAA Fuel or outside sign-ups. Safe to run again.

CREATE TABLE IF NOT EXISTS public.batch_monitor_results (
  account_id BIGINT NOT NULL,
  batch_no BIGINT NOT NULL,
  day DATE NOT NULL,
  trans_key BIGINT,
  account_label TEXT NOT NULL CHECK (char_length(account_label) BETWEEN 1 AND 200),
  status TEXT NOT NULL CHECK (status IN ('ok', 'warning', 'error')),
  invoices INTEGER NOT NULL DEFAULT 0,
  compared INTEGER NOT NULL DEFAULT 0,
  check_amount NUMERIC NOT NULL DEFAULT 0,
  -- [{ invoiceNo, broker, level, message }]: what is not all right, errors first. Capped by the app.
  problems JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(problems) = 'array' AND jsonb_array_length(problems) <= 300),
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  checked_by TEXT,
  PRIMARY KEY (account_id, batch_no)
);

CREATE INDEX IF NOT EXISTS batch_monitor_results_day_idx ON public.batch_monitor_results (day);

-- One row per 30-minute slot that someone has taken. The first to insert it runs the check.
CREATE TABLE IF NOT EXISTS public.batch_monitor_runs (
  slot TIMESTAMPTZ PRIMARY KEY,
  day DATE NOT NULL,
  started_by TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Who checked, and when, come from the sign-in whatever the browser sends.
CREATE OR REPLACE FUNCTION public.batch_monitor_stamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'batch_monitor_results' THEN
    NEW.checked_by := lower(coalesce(auth.jwt() ->> 'email', ''));
    NEW.checked_at := now();
  ELSE
    NEW.started_by := lower(coalesce(auth.jwt() ->> 'email', ''));
    NEW.started_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS batch_monitor_results_stamp ON public.batch_monitor_results;
CREATE TRIGGER batch_monitor_results_stamp
  BEFORE INSERT OR UPDATE ON public.batch_monitor_results
  FOR EACH ROW EXECUTE FUNCTION public.batch_monitor_stamp();

DROP TRIGGER IF EXISTS batch_monitor_runs_stamp ON public.batch_monitor_runs;
CREATE TRIGGER batch_monitor_runs_stamp
  BEFORE INSERT ON public.batch_monitor_runs
  FOR EACH ROW EXECUTE FUNCTION public.batch_monitor_stamp();

ALTER TABLE public.batch_monitor_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.batch_monitor_runs ENABLE ROW LEVEL SECURITY;

-- No deleting from the app. A taken slot cannot be changed.
REVOKE ALL ON public.batch_monitor_results, public.batch_monitor_runs FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.batch_monitor_results TO authenticated;
GRANT SELECT, INSERT ON public.batch_monitor_runs TO authenticated;

DO $$
DECLARE
  one TEXT;
  team CONSTANT TEXT :=
    'NOT public.is_aaa_fuel_user() AND (public.is_platform_admin() OR public.effective_owner_id() IN (SELECT public.provisioned_owner_ids()))';
BEGIN
  FOREACH one IN ARRAY ARRAY['batch_monitor_results', 'batch_monitor_runs'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', one || '_team', one);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (%s) WITH CHECK (%s)', one || '_team', one, team, team);
  END LOOP;
END;
$$;
