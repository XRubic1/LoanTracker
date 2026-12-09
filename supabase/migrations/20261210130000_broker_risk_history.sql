-- Broker risk module, phase 5: saved score history and the operational broker status. Safe to run again.
--   broker_risk_scores   one row each time a broker's score is recalculated and saved AND something changed (score,
--                        classification or scoring configuration). Append-only: never edited, never deleted by users.
--   broker_profiles      one row per broker: the operational status (Normal / Monitor / Restricted / Do Not Purchase),
--                        which is set only by a person and is independent of the score, plus the latest saved score
--                        and the one before it, so movement can be shown without reading the history.
--   broker_status_history  every status change with the explanation, append-only.
-- RLS is on with no policies: only the aging-invoices edge function (service role) reads or writes these.

CREATE TABLE IF NOT EXISTS public.broker_risk_scores (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id UUID NOT NULL,
  broker_key TEXT NOT NULL,
  broker_name TEXT NOT NULL,
  -- Null when there was not enough data to score.
  score NUMERIC(5, 1),
  previous_score NUMERIC(5, 1),
  classification TEXT,
  coverage NUMERIC(5, 1),
  config_version INTEGER NOT NULL,
  -- The parameter breakdown and exposure figures the score was built from.
  parameters JSONB NOT NULL DEFAULT '[]'::jsonb,
  exposure JSONB NOT NULL DEFAULT '{}'::jsonb,
  trigger TEXT NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual', 'cron', 'refresh')),
  calculated_by UUID,
  calculated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS broker_risk_scores_broker_idx ON public.broker_risk_scores (owner_id, broker_key, calculated_at DESC);

CREATE TABLE IF NOT EXISTS public.broker_profiles (
  owner_id UUID NOT NULL,
  broker_key TEXT NOT NULL,
  broker_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'normal' CHECK (status IN ('normal', 'monitor', 'restricted', 'do_not_purchase')),
  status_note TEXT,
  status_changed_at TIMESTAMPTZ,
  status_changed_by TEXT,
  last_score NUMERIC(5, 1),
  previous_score NUMERIC(5, 1),
  last_classification TEXT,
  last_config_version INTEGER,
  last_calculated_at TIMESTAMPTZ,
  PRIMARY KEY (owner_id, broker_key)
);

CREATE TABLE IF NOT EXISTS public.broker_status_history (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id UUID NOT NULL,
  broker_key TEXT NOT NULL,
  previous_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  note TEXT,
  changed_by UUID,
  changed_by_label TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS broker_status_history_idx ON public.broker_status_history (owner_id, broker_key, changed_at DESC);

CREATE OR REPLACE FUNCTION public.broker_history_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;
DROP TRIGGER IF EXISTS broker_risk_scores_no_change ON public.broker_risk_scores;
CREATE TRIGGER broker_risk_scores_no_change BEFORE UPDATE ON public.broker_risk_scores FOR EACH ROW EXECUTE FUNCTION public.broker_history_immutable();
DROP TRIGGER IF EXISTS broker_status_history_no_change ON public.broker_status_history;
CREATE TRIGGER broker_status_history_no_change BEFORE UPDATE ON public.broker_status_history FOR EACH ROW EXECUTE FUNCTION public.broker_history_immutable();

ALTER TABLE public.broker_risk_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.broker_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.broker_status_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.broker_risk_scores, public.broker_profiles, public.broker_status_history FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
