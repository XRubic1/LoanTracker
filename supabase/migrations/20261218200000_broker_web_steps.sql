-- What the worker did on a website lookup, step by step, for the person watching the invoice. Safe to run again. Already applied to ClientLoans.
ALTER TABLE public.broker_web_lookups ADD COLUMN IF NOT EXISTS steps JSONB NOT NULL DEFAULT '[]'::jsonb;
NOTIFY pgrst, 'reload schema';
