-- Every Saturday each client's whole year is read again, so an invoice reposted or charged back under another date is
-- picked up. It runs as the "Recalculate all" job, on the server. Safe to run again.
--
--   weekly_full_enabled  switch, ON. To stop it: UPDATE public.risk_sync_settings SET weekly_full_enabled = false WHERE id = 1;
--   weekly_full_at       when the last Saturday read was started.
--
-- pg_cron runs on UTC: every 10 minutes on Saturday from 03:00 to 11:59 UTC (from 04:00 in Skopje in winter, 05:00 in
-- summer), after the nightly window. The first call starts the job; later calls only restart it if it stopped.
ALTER TABLE public.risk_sync_settings ADD COLUMN IF NOT EXISTS weekly_full_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.risk_sync_settings ADD COLUMN IF NOT EXISTS weekly_full_at TIMESTAMPTZ;

DO $$
DECLARE
  fn_url text := 'https://xntxsecsdzqhpfcohylh.supabase.co/functions/v1/aging-invoices';
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'aging-risk-saturday') THEN
    PERFORM cron.unschedule('aging-risk-saturday');
  END IF;
  PERFORM cron.schedule(
    'aging-risk-saturday',
    '*/10 3-11 * * 6',
    format(
      $job$
      SELECT net.http_post(
        url := %L,
        headers := '{"Content-Type": "application/json"}'::jsonb,
        body := jsonb_build_object('trigger', 'weekly', 'secret', (SELECT cron_secret FROM public.risk_sync_settings WHERE id = 1)),
        timeout_milliseconds := 150000
      ) AS request_id;
      $job$,
      fn_url
    )
  );
END $$;

NOTIFY pgrst, 'reload schema';
