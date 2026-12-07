-- Daily summary: the short written summary of each client for the day (a few lines; {ai, bullets:[{text, kind}]}).
-- Safe to run again.
ALTER TABLE public.client_summary_days ADD COLUMN IF NOT EXISTS ai_summary JSONB;

NOTIFY pgrst, 'reload schema';
