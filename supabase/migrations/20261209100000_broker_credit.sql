-- Broker Credit: every invoice of the last 12 months of every client, with the broker, the invoice date, what is still
-- open and the date the broker paid (from the portal's reserve report "Pmt" lines). The Broker Credit tab sums it
-- per broker and month. Written only by the client-analysis function (service role). Safe to run again.

CREATE TABLE IF NOT EXISTS public.broker_credit_invoices (
  account_id BIGINT NOT NULL REFERENCES public.portal_upload_accounts (id) ON DELETE CASCADE,
  invoice_key BIGINT NOT NULL,
  broker_key TEXT NOT NULL,
  broker_name TEXT NOT NULL,
  debtor_key BIGINT,
  invoice_no TEXT,
  amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  balance NUMERIC(14, 2) NOT NULL DEFAULT 0,
  invoice_date DATE,
  -- The newest broker payment line on the invoice; null while nothing was found.
  paid_date DATE,
  refreshed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, invoice_key)
);

CREATE INDEX IF NOT EXISTS broker_credit_invoices_broker_idx ON public.broker_credit_invoices (broker_key, invoice_date);

ALTER TABLE public.broker_credit_invoices ENABLE ROW LEVEL SECURITY;
-- No policies: the app reads it through the client-analysis function only.

-- Per broker and invoice month, for the clients of one team.
CREATE OR REPLACE FUNCTION public.broker_credit_monthly(p_owner UUID, p_today DATE)
RETURNS TABLE (
  broker_key TEXT,
  broker_name TEXT,
  month DATE,
  billed_count INT,
  billed_amount NUMERIC,
  paid_count INT,
  paid_amount NUMERIC,
  days_sum NUMERIC,
  days_count INT,
  late_count INT,
  open_count INT,
  open_amount NUMERIC,
  open45_count INT,
  open45_amount NUMERIC,
  clients INT
)
LANGUAGE sql
STABLE
AS $$
  SELECT
    i.broker_key,
    max(i.broker_name),
    date_trunc('month', i.invoice_date)::date,
    count(*)::int,
    coalesce(sum(i.amount), 0),
    (count(*) FILTER (WHERE i.balance <= 0))::int,
    coalesce(sum(i.amount) FILTER (WHERE i.balance <= 0), 0),
    coalesce(sum(i.paid_date - i.invoice_date) FILTER (WHERE i.balance <= 0 AND i.paid_date IS NOT NULL AND i.paid_date >= i.invoice_date), 0),
    (count(*) FILTER (WHERE i.balance <= 0 AND i.paid_date IS NOT NULL AND i.paid_date >= i.invoice_date))::int,
    (count(*) FILTER (WHERE i.balance <= 0 AND i.paid_date IS NOT NULL AND i.paid_date - i.invoice_date > 45))::int,
    (count(*) FILTER (WHERE i.balance > 0))::int,
    coalesce(sum(i.balance) FILTER (WHERE i.balance > 0), 0),
    (count(*) FILTER (WHERE i.balance > 0 AND p_today - i.invoice_date > 45))::int,
    coalesce(sum(i.balance) FILTER (WHERE i.balance > 0 AND p_today - i.invoice_date > 45), 0),
    count(DISTINCT i.account_id)::int
  FROM public.broker_credit_invoices i
  JOIN public.portal_upload_accounts a ON a.id = i.account_id
  WHERE a.owner_id = p_owner AND i.invoice_date IS NOT NULL
  GROUP BY i.broker_key, date_trunc('month', i.invoice_date)
$$;

REVOKE ALL ON FUNCTION public.broker_credit_monthly(UUID, DATE) FROM PUBLIC, anon, authenticated;
