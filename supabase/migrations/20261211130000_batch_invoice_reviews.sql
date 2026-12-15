-- Batches page, Review batches: what a person decided about each invoice of a batch (good, or on hold with a note),
-- and who is working on which batch. One row per invoice, and one per batch, each stamped on the server with the
-- signed-in person's email and the time, so two people never overwrite each other's invoices and everyone sees who
-- is on a batch. Shared by every provisioned team, like page_label_examples. Safe to run again.

CREATE TABLE IF NOT EXISTS public.invoice_reviews (
  account_id BIGINT NOT NULL,
  trans_key BIGINT NOT NULL,
  invoice_key BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('good', 'hold')),
  note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 4000),
  reviewed_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, invoice_key)
);
CREATE INDEX IF NOT EXISTS invoice_reviews_batch ON public.invoice_reviews (account_id, trans_key);

CREATE TABLE IF NOT EXISTS public.batch_review_claims (
  account_id BIGINT NOT NULL,
  trans_key BIGINT NOT NULL,
  user_email TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, trans_key)
);

CREATE OR REPLACE FUNCTION public.review_stamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'invoice_reviews' THEN
    NEW.reviewed_by := lower(coalesce(auth.jwt() ->> 'email', ''));
  ELSE
    NEW.user_email := lower(coalesce(auth.jwt() ->> 'email', ''));
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS invoice_reviews_stamp ON public.invoice_reviews;
CREATE TRIGGER invoice_reviews_stamp BEFORE INSERT OR UPDATE ON public.invoice_reviews
  FOR EACH ROW EXECUTE FUNCTION public.review_stamp();
DROP TRIGGER IF EXISTS batch_review_claims_stamp ON public.batch_review_claims;
CREATE TRIGGER batch_review_claims_stamp BEFORE INSERT OR UPDATE ON public.batch_review_claims
  FOR EACH ROW EXECUTE FUNCTION public.review_stamp();

ALTER TABLE public.invoice_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.batch_review_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.invoice_reviews, public.batch_review_claims FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.invoice_reviews, public.batch_review_claims TO authenticated;

DO $$
DECLARE
  team CONSTANT TEXT :=
    'NOT public.is_aaa_fuel_user() AND (public.is_platform_admin() OR public.effective_owner_id() IN (SELECT public.provisioned_owner_ids()))';
BEGIN
  DROP POLICY IF EXISTS invoice_reviews_team ON public.invoice_reviews;
  EXECUTE format('CREATE POLICY invoice_reviews_team ON public.invoice_reviews FOR ALL TO authenticated USING (%s) WITH CHECK (%s)', team, team);
  DROP POLICY IF EXISTS batch_review_claims_team ON public.batch_review_claims;
  EXECUTE format('CREATE POLICY batch_review_claims_team ON public.batch_review_claims FOR ALL TO authenticated USING (%s) WITH CHECK (%s)', team, team);
END;
$$;
