-- Daily check: the BOL check's report for each invoice (what was read from the rate con and the BOL, and how they compare).
-- Safe to run again. Until it is run the check still works; the BOL details are just not kept.

ALTER TABLE public.batch_monitor_results ADD COLUMN IF NOT EXISTS bol_reports JSONB NOT NULL DEFAULT '[]'::jsonb;
