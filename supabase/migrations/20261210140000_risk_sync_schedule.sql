-- Broker risk module, phase 6: the nightly synchronisation at 00:00 Europe/Skopje and the per-broker refresh lock.
-- Safe to run again.
--
--   risk_sync_settings    one switch for the nightly run. OFF until you turn it on:
--                           UPDATE public.risk_sync_settings SET daily_enabled = true WHERE id = 1;
--   broker_refresh_locks  one row while a broker is being refreshed by hand; a second refresh of the same broker is refused.
--                         A lock older than 5 minutes is treated as dead, so a closed browser never blocks it for long.
--
-- Schedule. pg_cron runs on UTC and Skopje moves between UTC+1 (winter) and UTC+2 (summer), so a fixed UTC time would be
-- an hour off for half the year. Instead pg_cron calls the function every 5 minutes at 22:00-00:55 UTC (always covering
-- Skopje midnight), and the function itself only works while the clock in Europe/Skopje reads 00:00-02:59. It does each
-- client at most once a night (clients already done are skipped), so every later call in the window just carries on with
-- what is left, and a failed client is retried by the next call.

CREATE TABLE IF NOT EXISTS public.risk_sync_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  daily_enabled BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.risk_sync_settings (id, daily_enabled) VALUES (1, false) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.broker_refresh_locks (
  owner_id UUID NOT NULL,
  broker_key TEXT NOT NULL,
  token UUID NOT NULL DEFAULT gen_random_uuid(),
  started_by TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, broker_key)
);

ALTER TABLE public.risk_sync_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.broker_refresh_locks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.risk_sync_settings, public.broker_refresh_locks FROM anon, authenticated;

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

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
        body := '{"trigger": "cron"}'::jsonb,
        timeout_milliseconds := 150000
      ) AS request_id;
      $job$,
      fn_url
    )
  );
END $$;

NOTIFY pgrst, 'reload schema';
