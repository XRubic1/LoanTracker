-- Broker risk module, phase 1: the Aging Invoices population, editable invoice categories and a generic audit trail.
--   aging_invoices         ACTIVE aging list only: open invoices older than 45 days counted from the PURCHASE date
--                          (the portal's batch posting date). Paid invoices are deleted from it by the sync; history stays in
--                          broker_credit_invoices, the portal (notes, payments) and the tables below.
--   invoice_categories     per team, editable. Removing one archives it (archived_at), so nothing that used it is lost.
--   invoice_category_links which categories an invoice has (many each). Not tied to aging_invoices, so a paid invoice keeps its history.
--   aging_sync_runs        one row per synchronisation of a client, for monitoring and safe retries.
--   risk_audit_log         append-only trail of who changed what (insert only; updates and deletes are blocked by a trigger).
-- RLS is on with no policies: only the aging-invoices edge function (service role) reads or writes these. Safe to run again.

CREATE TABLE IF NOT EXISTS public.aging_invoices (
  account_id BIGINT NOT NULL REFERENCES public.portal_upload_accounts (id) ON DELETE CASCADE,
  invoice_key BIGINT NOT NULL,
  owner_id UUID NOT NULL,
  broker_key TEXT NOT NULL,
  broker_name TEXT NOT NULL,
  debtor_key BIGINT,
  invoice_no TEXT,
  amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  balance NUMERIC(14, 2) NOT NULL DEFAULT 0,
  invoice_date DATE,
  -- The portal's batch posting date. Aging is counted from this date only.
  purchase_date DATE NOT NULL,
  batch_no TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, invoice_key)
);
CREATE INDEX IF NOT EXISTS aging_invoices_owner_idx ON public.aging_invoices (owner_id, purchase_date);
CREATE INDEX IF NOT EXISTS aging_invoices_broker_idx ON public.aging_invoices (owner_id, broker_key);

CREATE TABLE IF NOT EXISTS public.invoice_categories (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id UUID NOT NULL,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_default BOOLEAN NOT NULL DEFAULT false,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS invoice_categories_name_uq ON public.invoice_categories (owner_id, lower(btrim(name))) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS public.invoice_category_links (
  account_id BIGINT NOT NULL REFERENCES public.portal_upload_accounts (id) ON DELETE CASCADE,
  invoice_key BIGINT NOT NULL,
  category_id BIGINT NOT NULL REFERENCES public.invoice_categories (id),
  assigned_by UUID,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, invoice_key, category_id)
);
CREATE INDEX IF NOT EXISTS invoice_category_links_cat_idx ON public.invoice_category_links (category_id);

CREATE TABLE IF NOT EXISTS public.aging_sync_runs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id UUID NOT NULL,
  account_id BIGINT REFERENCES public.portal_upload_accounts (id) ON DELETE CASCADE,
  trigger TEXT NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual', 'cron', 'refresh')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'failed')),
  processed INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0,
  no_purchase_date INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX IF NOT EXISTS aging_sync_runs_account_idx ON public.aging_sync_runs (account_id, started_at DESC);

CREATE TABLE IF NOT EXISTS public.risk_audit_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id UUID NOT NULL,
  -- The signed-in user, or null for the system (scheduled runs).
  actor_id UUID,
  actor_label TEXT NOT NULL DEFAULT 'system',
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  previous_value JSONB,
  new_value JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS risk_audit_log_owner_idx ON public.risk_audit_log (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS risk_audit_log_entity_idx ON public.risk_audit_log (entity_type, entity_id);

CREATE OR REPLACE FUNCTION public.risk_audit_log_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'risk_audit_log is append-only';
END;
$$;
DROP TRIGGER IF EXISTS risk_audit_log_no_change ON public.risk_audit_log;
CREATE TRIGGER risk_audit_log_no_change BEFORE UPDATE OR DELETE ON public.risk_audit_log FOR EACH ROW EXECUTE FUNCTION public.risk_audit_log_immutable();

ALTER TABLE public.aging_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_category_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.aging_sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.risk_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.aging_invoices, public.invoice_categories, public.invoice_category_links, public.aging_sync_runs, public.risk_audit_log FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
