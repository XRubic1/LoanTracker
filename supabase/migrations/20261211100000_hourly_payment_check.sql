-- Hourly check during business hours (Mon-Fri 08:00-17:59 Europe/Skopje) between the nightly full synchronisations:
-- re-reads invoices that had a payment or charge back in the portal's recent reserve report, and synchronises a client
-- when it has a newly purchased batch (see supabase/functions/aging-invoices/hourly.ts). Safe to run again.
--
--   risk_sync_settings.hourly_enabled   switch for the hourly check. OFF until you turn it on:
--                                         UPDATE public.risk_sync_settings SET hourly_enabled = true WHERE id = 1;
--   aging_batch_seen                    the purchased batches already seen per client, so only a NEW batch triggers work
--                                       (a client's first check only records them), and when each client was last checked.
--
-- pg_cron runs on UTC; Skopje is UTC+1 in winter and UTC+2 in summer, so it fires at minute 05 of UTC hours 05-16 on
-- weekdays and the function itself only works while the Skopje clock reads Mon-Fri 08:00-17:59.

ALTER TABLE public.risk_sync_settings ADD COLUMN IF NOT EXISTS hourly_enabled BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.aging_sync_runs DROP CONSTRAINT IF EXISTS aging_sync_runs_trigger_check;
ALTER TABLE public.aging_sync_runs ADD CONSTRAINT aging_sync_runs_trigger_check CHECK (trigger IN ('manual', 'cron', 'refresh', 'hourly'));

CREATE TABLE IF NOT EXISTS public.aging_batch_seen (
  account_id BIGINT NOT NULL REFERENCES public.portal_upload_accounts (id) ON DELETE CASCADE,
  batch_no INTEGER NOT NULL,
  post_date TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, batch_no)
);
ALTER TABLE public.aging_batch_seen ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.aging_batch_seen FROM anon, authenticated;

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

DO $$
DECLARE
  fn_url text := 'https://xntxsecsdzqhpfcohylh.supabase.co/functions/v1/aging-invoices';
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'aging-risk-hourly') THEN
    PERFORM cron.unschedule('aging-risk-hourly');
  END IF;
  PERFORM cron.schedule(
    'aging-risk-hourly',
    '5 5-16 * * 1-5',
    format(
      $job$
      SELECT net.http_post(
        url := %L,
        headers := '{"Content-Type": "application/json"}'::jsonb,
        body := jsonb_build_object('trigger', 'hourly', 'secret', (SELECT cron_secret FROM public.risk_sync_settings WHERE id = 1)),
        timeout_milliseconds := 150000
      ) AS request_id;
      $job$,
      fn_url
    )
  );
END $$;

NOTIFY pgrst, 'reload schema';
