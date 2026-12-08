-- Daily check: the facts behind each invoice's checklist (system vs rate con: broker, carrier, amount, load number).
-- Safe to run again. Until it is run the check still works; the checklists are just not kept.

ALTER TABLE public.batch_monitor_results ADD COLUMN IF NOT EXISTS invoice_checks JSONB NOT NULL DEFAULT '[]'::jsonb;
