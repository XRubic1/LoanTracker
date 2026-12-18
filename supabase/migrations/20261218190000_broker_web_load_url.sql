-- A load page address for a broker's website login (with {load} where the load number goes), so the worker opens a load directly.
-- Needs 20261218170000_broker_web_lookup.sql first. Safe to run again. Already applied to ClientLoans.
ALTER TABLE public.broker_web_logins ADD COLUMN IF NOT EXISTS load_url TEXT CHECK (load_url IS NULL OR (load_url ~* '^https://' AND char_length(load_url) <= 300));
NOTIFY pgrst, 'reload schema';
