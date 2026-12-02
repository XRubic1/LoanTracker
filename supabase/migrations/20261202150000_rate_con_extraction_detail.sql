-- Batches page, Rate con profile: every field the reader extracts (not only the amount, load, pickup and
-- delivery), who each rate con belongs to so the ones with something missing can be inspected and read again,
-- and the right to clear the profile's own statistics ("Clear profile data").
-- Needs 20261202120000_rate_con_profile.sql and 20261202140000_rate_con_extractions.sql run first.
-- Learned data (rules, broker facts and sightings, ledger, logos, ignored domains) is NOT given a DELETE grant here.
-- Safe to run again.

ALTER TABLE public.rate_con_extractions ADD COLUMN IF NOT EXISTS invoice_no TEXT NOT NULL DEFAULT '';
ALTER TABLE public.rate_con_extractions ADD COLUMN IF NOT EXISTS client_name TEXT NOT NULL DEFAULT '';
ALTER TABLE public.rate_con_extractions ADD COLUMN IF NOT EXISTS got_carrier BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.rate_con_extractions ADD COLUMN IF NOT EXISTS got_domains BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.rate_con_extractions ADD COLUMN IF NOT EXISTS got_pickup_date BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.rate_con_extractions ADD COLUMN IF NOT EXISTS got_pickup_time BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.rate_con_extractions ADD COLUMN IF NOT EXISTS got_pickup_ref BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.rate_con_extractions ADD COLUMN IF NOT EXISTS got_delivery_date BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.rate_con_extractions ADD COLUMN IF NOT EXISTS got_delivery_time BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.rate_con_extractions ADD COLUMN IF NOT EXISTS got_delivery_ref BOOLEAN NOT NULL DEFAULT false;
-- False for rows saved before the columns above existed: those fields are unknown for them, not missing.
ALTER TABLE public.rate_con_extractions ADD COLUMN IF NOT EXISTS has_detail BOOLEAN NOT NULL DEFAULT false;

-- Clearing: only the profile's own statistics and extraction records. The row rules (FOR ALL) already cover
-- deleting; only the table privilege was withheld.
GRANT DELETE ON
  public.rate_con_extractions,
  public.rate_con_page_stats,
  public.rate_con_phrases,
  public.rate_con_positions,
  public.rate_con_layouts
TO authenticated;
