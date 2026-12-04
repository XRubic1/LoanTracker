-- Purchased batches ("schedules") per client portal login, to see which weekday each client submits.
-- One row per batch. Read by the client-analysis function (service role) only.
CREATE TABLE IF NOT EXISTS public.client_analysis_batches (
  account_id BIGINT NOT NULL REFERENCES public.portal_upload_accounts (id) ON DELETE CASCADE,
  trans_key BIGINT NOT NULL,
  batch_no BIGINT,
  post_date DATE NOT NULL,
  amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  invoice_count INTEGER NOT NULL DEFAULT 0,
  status TEXT,
  collected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, trans_key)
);

CREATE INDEX IF NOT EXISTS client_analysis_batches_day_idx ON public.client_analysis_batches (account_id, post_date);

ALTER TABLE public.client_analysis_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_analysis_batches FROM anon, authenticated;
