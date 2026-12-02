-- Automatic domain approval: a domain seen on most of a broker's paid invoices is confirmed by the app, and
-- marked automatic so it can be found and rejected. Run after 20261201120000_broker_knowledge.sql. Safe to run again.

ALTER TABLE public.broker_facts ADD COLUMN IF NOT EXISTS auto_confirmed BOOLEAN NOT NULL DEFAULT false;

-- As before, plus: a new row is never automatic; the marker only changes together with the status, and only a
-- move to 'confirmed' can set it. A person rejecting, ignoring, resetting or re-approving a domain clears it.
CREATE OR REPLACE FUNCTION public.broker_facts_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'candidate';
    NEW.reviewed_by := NULL;
    NEW.reviewed_at := NULL;
    NEW.auto_confirmed := false;
    RETURN NEW;
  END IF;
  NEW.broker_key := OLD.broker_key;
  NEW.broker_name := OLD.broker_name;
  NEW.kind := OLD.kind;
  NEW.value := OLD.value;
  NEW.created_at := OLD.created_at;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.reviewed_by := lower(coalesce(auth.jwt() ->> 'email', ''));
    NEW.reviewed_at := now();
    NEW.auto_confirmed := (NEW.status = 'confirmed' AND coalesce(NEW.auto_confirmed, false));
  ELSE
    NEW.reviewed_by := OLD.reviewed_by;
    NEW.reviewed_at := OLD.reviewed_at;
    NEW.auto_confirmed := OLD.auto_confirmed;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS broker_facts_guard ON public.broker_facts;
CREATE TRIGGER broker_facts_guard
  BEFORE INSERT OR UPDATE ON public.broker_facts
  FOR EACH ROW EXECUTE FUNCTION public.broker_facts_guard();

-- The same view with auto_confirmed added at the end (CREATE OR REPLACE VIEW cannot reorder columns).
CREATE OR REPLACE VIEW public.broker_knowledge WITH (security_invoker = true) AS
SELECT
  f.id, f.broker_key, f.broker_name, f.kind, f.value, f.status, f.reviewed_by, f.reviewed_at,
  count(DISTINCT (s.account_id, s.invoice_key)) FILTER (WHERE s.id IS NOT NULL) AS invoices,
  count(DISTINCT (s.account_id, s.batch_no)) FILTER (WHERE s.id IS NOT NULL) AS batches,
  max(s.example) AS example,
  f.auto_confirmed
FROM public.broker_facts f
LEFT JOIN public.broker_sightings s ON s.broker_key = f.broker_key AND s.kind = f.kind AND s.value = f.value
GROUP BY f.id;

REVOKE ALL ON public.broker_knowledge FROM anon, authenticated;
GRANT SELECT ON public.broker_knowledge TO authenticated;
