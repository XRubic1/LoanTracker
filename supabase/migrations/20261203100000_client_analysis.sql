-- Client Analysis tab: monthly figures per client portal login, read from the TruFunding portal.
--   client_analysis_daily    one snapshot a day (balances, reserves, top debtors); monthly averages come from these
--   client_analysis_months   one row a month (sales, invoice count, dilution inputs) plus typed-in overrides
--   client_analysis_settings per-client advance rate and the few figures the portal does not give
-- RLS is on with no policies: only the client-analysis edge function (service role) reads or writes these.

CREATE TABLE IF NOT EXISTS public.client_analysis_settings (
  account_id BIGINT PRIMARY KEY REFERENCES public.portal_upload_accounts (id) ON DELETE CASCADE,
  -- Percent advanced on an invoice; the reserve held back is (100 - advance rate) % of A/R.
  advance_rate NUMERIC(6, 3) NOT NULL DEFAULT 98,
  hold_accounts NUMERIC(14, 2) NOT NULL DEFAULT 0,
  active_debtors INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.client_analysis_daily (
  account_id BIGINT NOT NULL REFERENCES public.portal_upload_accounts (id) ON DELETE CASCADE,
  day DATE NOT NULL,
  ar_balance NUMERIC(14, 2) NOT NULL,
  cash_reserves NUMERIC(14, 2) NOT NULL DEFAULT 0,
  escrow_reserves NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_loan NUMERIC(14, 2) NOT NULL DEFAULT 0,
  advanced_balance NUMERIC(14, 2) NOT NULL DEFAULT 0,
  credit_limit NUMERIC(14, 2) NOT NULL DEFAULT 0,
  top_debtors JSONB NOT NULL DEFAULT '[]'::jsonb,
  collected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, day)
);

CREATE TABLE IF NOT EXISTS public.client_analysis_months (
  account_id BIGINT NOT NULL REFERENCES public.portal_upload_accounts (id) ON DELETE CASCADE,
  -- First day of the month.
  month DATE NOT NULL,
  sales NUMERIC(14, 2),
  invoice_count INTEGER,
  collections NUMERIC(14, 2),
  chargebacks NUMERIC(14, 2),
  chargebacks_other NUMERIC(14, 2),
  give_backs NUMERIC(14, 2),
  refreshed_at TIMESTAMPTZ,
  -- Figures a person typed in (earnings, dilution, avg_balance, avg_funds, avg_invoice, sales). They win over
  -- anything calculated, and a refresh never overwrites them.
  manual JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, month)
);

ALTER TABLE public.client_analysis_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_analysis_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_analysis_months ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_analysis_settings FROM anon, authenticated;
REVOKE ALL ON public.client_analysis_daily FROM anon, authenticated;
REVOKE ALL ON public.client_analysis_months FROM anon, authenticated;

-- Schedules. Both call the client-analysis function in four staggered parts (each takes a quarter of the
-- clients), so one slow login cannot hold up the rest. The function does nothing twice: a client done in the
-- last 3 hours (daily) or already read after the month ended (monthly) is skipped.
--   daily    03:30 UTC  snapshot balances + refresh this month (and last month during the first days)
--   monthly  06:00 UTC on the 1st  final figures for the month that just ended
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

DO $$
DECLARE
  fn_url text := 'https://xntxsecsdzqhpfcohylh.supabase.co/functions/v1/client-analysis';
  i int;
BEGIN
  FOR i IN 0..3 LOOP
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'client-analysis-daily-part-' || i) THEN
      PERFORM cron.unschedule('client-analysis-daily-part-' || i);
    END IF;
    PERFORM cron.schedule(
      'client-analysis-daily-part-' || i,
      format('%s 3 * * *', 30 + i * 5),
      format(
        $job$
        SELECT net.http_post(
          url := %L,
          headers := '{"Content-Type": "application/json"}'::jsonb,
          body := '{"trigger": "cron", "mode": "daily", "part": %s, "parts": 4}'::jsonb,
          timeout_milliseconds := 150000
        ) AS request_id;
        $job$,
        fn_url,
        i
      )
    );

    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'client-analysis-monthly-part-' || i) THEN
      PERFORM cron.unschedule('client-analysis-monthly-part-' || i);
    END IF;
    PERFORM cron.schedule(
      'client-analysis-monthly-part-' || i,
      format('%s 6 1 * *', i * 5),
      format(
        $job$
        SELECT net.http_post(
          url := %L,
          headers := '{"Content-Type": "application/json"}'::jsonb,
          body := '{"trigger": "cron", "mode": "monthly", "part": %s, "parts": 4}'::jsonb,
          timeout_milliseconds := 150000
        ) AS request_id;
        $job$,
        fn_url,
        i
      )
    );
  END LOOP;
END $$;

-- Make the API see the new tables straight away.
NOTIFY pgrst, 'reload schema';
