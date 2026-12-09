-- Broker risk module, phase 3: the saved scoring configuration (weights, thresholds, classifications) and the purchase
-- date on the broker history, which the payment-performance parameters count from. Safe to run again.
--   risk_scoring_configs  one row per saved version, per team. The newest version is the active one. Append-only, so a
--                         later score can always say which configuration produced it.

CREATE TABLE IF NOT EXISTS public.risk_scoring_configs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id UUID NOT NULL,
  version INTEGER NOT NULL,
  config JSONB NOT NULL,
  note TEXT,
  created_by UUID,
  created_by_label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_id, version)
);

CREATE OR REPLACE FUNCTION public.risk_scoring_configs_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'risk_scoring_configs is append-only';
END;
$$;
DROP TRIGGER IF EXISTS risk_scoring_configs_no_change ON public.risk_scoring_configs;
CREATE TRIGGER risk_scoring_configs_no_change BEFORE UPDATE ON public.risk_scoring_configs FOR EACH ROW EXECUTE FUNCTION public.risk_scoring_configs_immutable();

ALTER TABLE public.risk_scoring_configs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.risk_scoring_configs FROM anon, authenticated;

-- The portal's batch posting date per invoice (null until the history is read again with this version of the function).
ALTER TABLE public.broker_credit_invoices ADD COLUMN IF NOT EXISTS purchase_date DATE;
CREATE INDEX IF NOT EXISTS broker_credit_invoices_purchase_idx ON public.broker_credit_invoices (broker_key, purchase_date);

NOTIFY pgrst, 'reload schema';
