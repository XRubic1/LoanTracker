-- Broker risk module: remembers when the Super Admin "Sync aging & broker risk" button last ran to completion,
-- so a second click the same day is held back with an override instead of re-reading every client's portal. Safe to run again.

ALTER TABLE public.risk_sync_settings ADD COLUMN IF NOT EXISTS last_full_sync_at TIMESTAMPTZ;
ALTER TABLE public.risk_sync_settings ADD COLUMN IF NOT EXISTS last_full_sync_by TEXT;

NOTIFY pgrst, 'reload schema';
