-- Broker risk module: a saved summary of every broker's current score, so the Broker Risk list can be paged, filtered and
-- sorted by the database instead of re-scoring thousands of brokers on every page load. Safe to run again.
--
-- It is rewritten by "Recalculate & save scores", by the nightly run and (for one broker) by Refresh Data. A team owner who
-- is a platform admin has one set of rows for the all-teams view ('all') and ordinary teams have their own ('team').

CREATE TABLE IF NOT EXISTS public.broker_risk_summary (
  owner_id UUID NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('all', 'team')),
  broker_key TEXT NOT NULL,
  broker_name TEXT NOT NULL,
  score NUMERIC,
  class_key TEXT,
  class_label TEXT,
  coverage NUMERIC NOT NULL DEFAULT 0,
  aging_balance NUMERIC NOT NULL DEFAULT 0,
  aging_count INTEGER NOT NULL DEFAULT 0,
  volume NUMERIC NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'normal',
  config_version INTEGER,
  calculated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, scope, broker_key)
);
CREATE INDEX IF NOT EXISTS broker_risk_summary_score_idx ON public.broker_risk_summary (owner_id, scope, score);
CREATE INDEX IF NOT EXISTS broker_risk_summary_balance_idx ON public.broker_risk_summary (owner_id, scope, aging_balance DESC);
CREATE INDEX IF NOT EXISTS broker_risk_summary_name_idx ON public.broker_risk_summary (owner_id, scope, broker_name);

ALTER TABLE public.broker_risk_summary ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.broker_risk_summary FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
