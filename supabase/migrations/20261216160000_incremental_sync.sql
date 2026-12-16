-- Syncs read only what changed since the last one. This remembers, per client login, when it was last read and in
-- full, so a new client, a changed login or a week-old full read gets the whole year again. Safe to run again.
CREATE TABLE IF NOT EXISTS public.client_sync_state (
  account_id BIGINT PRIMARY KEY REFERENCES public.portal_upload_accounts (id) ON DELETE CASCADE,
  full_read_at TIMESTAMPTZ NOT NULL,
  read_at TIMESTAMPTZ NOT NULL,
  -- The portal username that was read; another one means other data.
  username TEXT NOT NULL
);
ALTER TABLE public.client_sync_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_sync_state FROM anon, authenticated;

ALTER TABLE public.broker_credit_invoices ADD COLUMN IF NOT EXISTS batch_no TEXT;
-- How each sync read the portal: 'changes', 'full', or 'full: <why the short read gave up>'.
ALTER TABLE public.aging_sync_runs ADD COLUMN IF NOT EXISTS read_mode TEXT;

NOTIFY pgrst, 'reload schema';
