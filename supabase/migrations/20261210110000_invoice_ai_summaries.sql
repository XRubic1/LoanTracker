-- Broker risk module, phase 2: every AI summary of an aging invoice is kept, never overwritten.
-- Written only by the aging-invoices edge function (service role), and only when a person asks for it.
-- Append-only: updates and deletes are blocked by a trigger. Safe to run again.

CREATE TABLE IF NOT EXISTS public.invoice_ai_summaries (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id UUID NOT NULL,
  account_id BIGINT NOT NULL REFERENCES public.portal_upload_accounts (id) ON DELETE CASCADE,
  invoice_key BIGINT NOT NULL,
  invoice_no TEXT,
  broker_name TEXT,
  -- Short copy of "what is wrong", so the list can show the current issue without reading the whole summary.
  issue TEXT,
  summary JSONB NOT NULL,
  -- Suggestions only. Nothing here ever changes the invoice's categories.
  suggested_category_ids BIGINT[] NOT NULL DEFAULT '{}',
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  requested_by UUID,
  requested_by_label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoice_ai_summaries_invoice_idx ON public.invoice_ai_summaries (account_id, invoice_key, created_at DESC);
CREATE INDEX IF NOT EXISTS invoice_ai_summaries_owner_idx ON public.invoice_ai_summaries (owner_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.invoice_ai_summaries_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'invoice_ai_summaries is append-only';
END;
$$;
DROP TRIGGER IF EXISTS invoice_ai_summaries_no_change ON public.invoice_ai_summaries;
CREATE TRIGGER invoice_ai_summaries_no_change BEFORE UPDATE ON public.invoice_ai_summaries FOR EACH ROW EXECUTE FUNCTION public.invoice_ai_summaries_immutable();
-- No delete trigger on purpose: removing a client login cascades its history away. Ordinary users have no delete access (RLS, no policies).

ALTER TABLE public.invoice_ai_summaries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.invoice_ai_summaries FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
