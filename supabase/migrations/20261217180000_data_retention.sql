-- Keeps old data from piling up, while keeping a trail of what happened. Safe to run again.
-- Nothing people decided is touched: holds, notes, status changes, upload log and the risk audit log stay.

-- 1. Score history rows stay append-only, except that the nightly job may drop an entry's large breakdown.
CREATE OR REPLACE FUNCTION public.broker_score_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.parameters = '[]'::jsonb AND (to_jsonb(NEW) - 'parameters') = (to_jsonb(OLD) - 'parameters') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'broker_risk_scores is append-only';
END;
$$;
DROP TRIGGER IF EXISTS broker_risk_scores_no_change ON public.broker_risk_scores;
CREATE TRIGGER broker_risk_scores_no_change BEFORE UPDATE ON public.broker_risk_scores
  FOR EACH ROW EXECUTE FUNCTION public.broker_score_guard();

-- 2. Paid invoices older than 13 months are kept as one line per client, broker and month. Purchased volume uses
--    the last 12 months; the payment-speed part of a score uses every invoice kept, so it now covers about 13 months.
CREATE TABLE IF NOT EXISTS public.broker_invoice_history (
  account_id BIGINT NOT NULL,
  broker_key TEXT NOT NULL,
  month DATE NOT NULL,
  broker_name TEXT NOT NULL,
  invoices INTEGER NOT NULL,
  amount NUMERIC(16, 2) NOT NULL,
  paid_invoices INTEGER NOT NULL,
  -- Days from invoice to payment, added up over the paid invoices; divide by paid_invoices for the average.
  pay_days BIGINT NOT NULL,
  PRIMARY KEY (account_id, broker_key, month)
);
ALTER TABLE public.broker_invoice_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.broker_invoice_history FROM anon, authenticated;

-- 3. What is left of old log lines: how many there were each month, and how many of them failed.
CREATE TABLE IF NOT EXISTS public.pruned_log_summary (
  source TEXT NOT NULL,
  month DATE NOT NULL,
  entries INTEGER NOT NULL,
  problems INTEGER NOT NULL,
  PRIMARY KEY (source, month)
);
ALTER TABLE public.pruned_log_summary ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pruned_log_summary FROM anon, authenticated;

-- 4. The nightly tidy-up.
CREATE OR REPLACE FUNCTION public.prune_old_data() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- One statement, so an invoice is never removed without being added to the history.
  WITH gone AS (
    DELETE FROM public.broker_credit_invoices
    WHERE balance <= 0 AND invoice_date < current_date - interval '13 months'
    RETURNING account_id, broker_key, broker_name, amount, invoice_date, paid_date
  )
  INSERT INTO public.broker_invoice_history AS h (account_id, broker_key, month, broker_name, invoices, amount, paid_invoices, pay_days)
  SELECT account_id, broker_key, date_trunc('month', invoice_date)::date, max(broker_name), count(*), sum(amount),
         count(paid_date), coalesce(sum(paid_date - invoice_date), 0)
  FROM gone
  GROUP BY account_id, broker_key, date_trunc('month', invoice_date)::date
  ON CONFLICT (account_id, broker_key, month) DO UPDATE SET
    invoices = h.invoices + excluded.invoices,
    amount = h.amount + excluded.amount,
    paid_invoices = h.paid_invoices + excluded.paid_invoices,
    pay_days = h.pay_days + excluded.pay_days;

  -- Score history: only a broker's newest entry keeps the breakdown; entries over two years old go.
  UPDATE public.broker_risk_scores SET parameters = '[]'::jsonb
    WHERE parameters <> '[]'::jsonb
      AND id NOT IN (SELECT DISTINCT ON (owner_id, broker_key) id FROM public.broker_risk_scores ORDER BY owner_id, broker_key, calculated_at DESC, id DESC);
  DELETE FROM public.broker_risk_scores
    WHERE calculated_at < now() - interval '24 months'
      AND id NOT IN (SELECT DISTINCT ON (owner_id, broker_key) id FROM public.broker_risk_scores ORDER BY owner_id, broker_key, calculated_at DESC, id DESC);

  -- Insurance lookups: a found cancellation is kept for good, routine answers for 90 days.
  WITH gone AS (
    DELETE FROM public.brokersnapshot_api_logs
    WHERE created_at < now() - interval '90 days' AND cancellation_detected IS NOT TRUE
    RETURNING created_at, success
  )
  INSERT INTO public.pruned_log_summary AS p (source, month, entries, problems)
  SELECT 'insurance lookups', date_trunc('month', created_at)::date, count(*), count(*) FILTER (WHERE success IS NOT TRUE) FROM gone GROUP BY 2
  ON CONFLICT (source, month) DO UPDATE SET entries = p.entries + excluded.entries, problems = p.problems + excluded.problems;

  -- Sync runs: 90 days, always keeping each client's last good one.
  WITH gone AS (
    DELETE FROM public.aging_sync_runs r
    WHERE r.started_at < now() - interval '90 days'
      AND r.id NOT IN (SELECT DISTINCT ON (account_id) id FROM public.aging_sync_runs WHERE status = 'ok' ORDER BY account_id, started_at DESC)
    RETURNING started_at, status
  )
  INSERT INTO public.pruned_log_summary AS p (source, month, entries, problems)
  SELECT 'aging sync runs', date_trunc('month', started_at)::date, count(*), count(*) FILTER (WHERE status <> 'ok') FROM gone GROUP BY 2
  ON CONFLICT (source, month) DO UPDATE SET entries = p.entries + excluded.entries, problems = p.problems + excluded.problems;

  -- The scheduler's own run list.
  DELETE FROM cron.job_run_details WHERE end_time < now() - interval '14 days';
END;
$$;
REVOKE ALL ON FUNCTION public.prune_old_data() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('prune-old-data', '40 2 * * *', 'SELECT public.prune_old_data()');
