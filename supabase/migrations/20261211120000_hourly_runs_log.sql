-- One row per client per hourly check (see supabase/functions/aging-invoices/hourly.ts), for the Super Admin "Hourly runs"
-- table: what the check read, what it re-read, what changed. `details` holds the per-invoice list and the new batch numbers.
-- Records older than 30 days are deleted by the check itself. Only the edge function (service role) reads or writes it.

CREATE TABLE IF NOT EXISTS public.aging_hourly_runs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id UUID,
  account_id BIGINT NOT NULL REFERENCES public.portal_upload_accounts (id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'failed')),
  report_rows INTEGER NOT NULL DEFAULT 0,
  invoices_moved INTEGER NOT NULL DEFAULT 0,
  reread INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  balance_changed INTEGER NOT NULL DEFAULT 0,
  unchanged INTEGER NOT NULL DEFAULT 0,
  not_open INTEGER NOT NULL DEFAULT 0,
  batches_listed INTEGER NOT NULL DEFAULT 0,
  new_batches INTEGER NOT NULL DEFAULT 0,
  first_check BOOLEAN NOT NULL DEFAULT false,
  synced BOOLEAN NOT NULL DEFAULT false,
  sync_read INTEGER NOT NULL DEFAULT 0,
  sync_added INTEGER NOT NULL DEFAULT 0,
  sync_updated INTEGER NOT NULL DEFAULT 0,
  sync_removed INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  details JSONB
);
CREATE INDEX IF NOT EXISTS aging_hourly_runs_started_idx ON public.aging_hourly_runs (started_at DESC);
CREATE INDEX IF NOT EXISTS aging_hourly_runs_account_idx ON public.aging_hourly_runs (account_id, started_at DESC);
ALTER TABLE public.aging_hourly_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.aging_hourly_runs FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
