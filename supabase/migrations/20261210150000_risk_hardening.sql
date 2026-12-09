-- Broker risk module, phase 7: a shared secret for the nightly call, and indexes for the all-teams views.
-- Safe to run again. Apply this BEFORE deploying the phase 7 aging-invoices function.
--
--   risk_sync_settings.cron_secret   random value kept only in the database. The nightly job sends it and the function
--                                    refuses an unauthenticated "cron" call that does not carry it, so a stranger who finds
--                                    the function URL cannot make it read every client's portal.

ALTER TABLE public.risk_sync_settings ADD COLUMN IF NOT EXISTS cron_secret TEXT NOT NULL DEFAULT gen_random_uuid()::text;

DO $$
DECLARE
  fn_url text := 'https://xntxsecsdzqhpfcohylh.supabase.co/functions/v1/aging-invoices';
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'aging-risk-nightly') THEN
    PERFORM cron.unschedule('aging-risk-nightly');
  END IF;
  PERFORM cron.schedule(
    'aging-risk-nightly',
    '*/5 22,23,0 * * *',
    format(
      $job$
      SELECT net.http_post(
        url := %L,
        headers := '{"Content-Type": "application/json"}'::jsonb,
        body := jsonb_build_object('trigger', 'cron', 'secret', (SELECT cron_secret FROM public.risk_sync_settings WHERE id = 1)),
        timeout_milliseconds := 150000
      ) AS request_id;
      $job$,
      fn_url
    )
  );
END $$;

-- The all-teams views read without an owner filter, so they need their own indexes.
CREATE INDEX IF NOT EXISTS aging_invoices_broker_all_idx ON public.aging_invoices (broker_key);
CREATE INDEX IF NOT EXISTS aging_invoices_account_idx ON public.aging_invoices (account_id, invoice_key);
CREATE INDEX IF NOT EXISTS broker_credit_invoices_account_idx ON public.broker_credit_invoices (account_id, invoice_key);
CREATE INDEX IF NOT EXISTS broker_credit_invoices_nodate_idx ON public.broker_credit_invoices (account_id) WHERE purchase_date IS NULL;
CREATE INDEX IF NOT EXISTS risk_audit_log_recent_idx ON public.risk_audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS aging_sync_runs_recent_idx ON public.aging_sync_runs (started_at DESC);

NOTIFY pgrst, 'reload schema';
