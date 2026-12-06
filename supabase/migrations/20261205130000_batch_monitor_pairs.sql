-- Daily check: what a person's "mark OK" and "wrong broker" teach. Each decision remembers which broker was billed and
-- what the rate con showed (its signature), so the same pair is settled (or flagged at once) next time, at any client.
-- Safe to run again.

ALTER TABLE public.batch_monitor_verdicts ADD COLUMN IF NOT EXISTS broker_key TEXT CHECK (char_length(broker_key) <= 300);
ALTER TABLE public.batch_monitor_verdicts ADD COLUMN IF NOT EXISTS signature TEXT CHECK (char_length(signature) <= 600);

CREATE INDEX IF NOT EXISTS batch_monitor_verdicts_pair_idx ON public.batch_monitor_verdicts (broker_key, signature);
