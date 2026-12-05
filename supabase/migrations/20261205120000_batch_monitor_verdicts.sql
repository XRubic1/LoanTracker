-- Daily check: what a person decided about an invoice the check flagged (a real wrong broker, or a false alarm), and
-- a few invoices it passed that are put up for a spot check. This is how the check is measured. Shared by every
-- provisioned team, like broker_facts. Safe to run again.

CREATE TABLE IF NOT EXISTS public.batch_monitor_verdicts (
  account_id BIGINT NOT NULL,
  batch_no BIGINT NOT NULL,
  invoice_no TEXT NOT NULL CHECK (char_length(invoice_no) BETWEEN 1 AND 100),
  day DATE NOT NULL,
  account_label TEXT NOT NULL DEFAULT '' CHECK (char_length(account_label) <= 200),
  broker TEXT NOT NULL DEFAULT '' CHECK (char_length(broker) <= 300),
  -- 'flagged': the check raised it. 'sample': the check passed it and it is up for a spot check.
  source TEXT NOT NULL CHECK (source IN ('flagged', 'sample')),
  -- What the check said: its kind (not_on_rc, other_company, ...) and level.
  kind TEXT CHECK (char_length(kind) <= 60),
  level TEXT CHECK (level IN ('ok', 'warning', 'error')),
  ai_checked BOOLEAN NOT NULL DEFAULT false,
  note TEXT CHECK (char_length(note) <= 600),
  -- What a person decided: 'wrong' (billed to the wrong broker) or 'ok'. Null while a sample waits.
  verdict TEXT CHECK (verdict IN ('wrong', 'ok')),
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, batch_no, invoice_no)
);

CREATE INDEX IF NOT EXISTS batch_monitor_verdicts_day_idx ON public.batch_monitor_verdicts (day);

CREATE OR REPLACE FUNCTION public.batch_monitor_verdict_stamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.verdict IS NOT NULL THEN
    NEW.decided_by := lower(coalesce(auth.jwt() ->> 'email', ''));
    NEW.decided_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS batch_monitor_verdicts_stamp ON public.batch_monitor_verdicts;
CREATE TRIGGER batch_monitor_verdicts_stamp
  BEFORE INSERT OR UPDATE ON public.batch_monitor_verdicts
  FOR EACH ROW EXECUTE FUNCTION public.batch_monitor_verdict_stamp();

ALTER TABLE public.batch_monitor_verdicts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.batch_monitor_verdicts FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.batch_monitor_verdicts TO authenticated;

DO $$
DECLARE
  team CONSTANT TEXT :=
    'NOT public.is_aaa_fuel_user() AND (public.is_platform_admin() OR public.effective_owner_id() IN (SELECT public.provisioned_owner_ids()))';
BEGIN
  DROP POLICY IF EXISTS batch_monitor_verdicts_team ON public.batch_monitor_verdicts;
  EXECUTE format('CREATE POLICY batch_monitor_verdicts_team ON public.batch_monitor_verdicts FOR ALL TO authenticated USING (%s) WITH CHECK (%s)', team, team);
END;
$$;
