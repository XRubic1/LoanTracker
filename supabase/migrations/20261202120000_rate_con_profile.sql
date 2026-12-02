-- Batches page: what rate confirmations look like, learned by counting short phrases (headings and field
-- labels) per kind of page. It is statistics, not AI. No page and no line of text is ever stored: only
-- counts, normalised phrases of one to four lowercase words, and fingerprints of a layout's opening wording.
-- Shared by every provisioned team, like broker_facts. Not for AAA Fuel or outside sign-ups. Safe to run again.

CREATE TABLE IF NOT EXISTS public.rate_con_page_stats (
  kind TEXT NOT NULL CHECK (kind IN ('rate_con', 'invoice', 'delivery_paper', 'other')),
  broker_key TEXT NOT NULL CHECK (char_length(broker_key) BETWEEN 1 AND 200),
  pages BIGINT NOT NULL DEFAULT 0 CHECK (pages >= 0),
  with_text BIGINT NOT NULL DEFAULT 0 CHECK (with_text >= 0),
  invoices BIGINT NOT NULL DEFAULT 0 CHECK (invoices >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, broker_key)
);

CREATE TABLE IF NOT EXISTS public.rate_con_phrases (
  kind TEXT NOT NULL CHECK (kind IN ('rate_con', 'invoice', 'delivery_paper')),
  broker_key TEXT NOT NULL CHECK (char_length(broker_key) BETWEEN 1 AND 200),
  -- A field label ends with ":"; a heading does not. Lowercase letters only, never digits or values.
  phrase TEXT NOT NULL CHECK (phrase ~ '^[a-z#&'' ]{2,60}:?$'),
  pages BIGINT NOT NULL DEFAULT 0 CHECK (pages >= 0),
  invoices BIGINT NOT NULL DEFAULT 0 CHECK (invoices >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, broker_key, phrase)
);

-- Where in the packet pages of each kind sit (10 means "10th or later").
CREATE TABLE IF NOT EXISTS public.rate_con_positions (
  kind TEXT NOT NULL CHECK (kind IN ('rate_con', 'invoice', 'delivery_paper', 'other')),
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 10),
  pages BIGINT NOT NULL DEFAULT 0 CHECK (pages >= 0),
  PRIMARY KEY (kind, position)
);

-- How many different layouts each broker uses: a fingerprint of a rate con's opening headings.
CREATE TABLE IF NOT EXISTS public.rate_con_layouts (
  broker_key TEXT NOT NULL CHECK (char_length(broker_key) BETWEEN 1 AND 200),
  layout TEXT NOT NULL CHECK (layout ~ '^[0-9a-f]{8}$'),
  invoices BIGINT NOT NULL DEFAULT 0 CHECK (invoices >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (broker_key, layout)
);

-- Adds one invoice's counts to the totals in one step, so a reading is all counted or not at all.
-- delta = { stats: [...], phrases: [...], positions: [...], layouts: [...] }. Runs as the caller (security
-- invoker), so the tables' row rules apply.
CREATE OR REPLACE FUNCTION public.record_rate_con_samples(delta JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF delta IS NULL OR jsonb_typeof(delta) <> 'object' THEN
    RAISE EXCEPTION 'delta must be an object';
  END IF;
  IF jsonb_array_length(coalesce(delta -> 'phrases', '[]'::jsonb)) > 2000
     OR jsonb_array_length(coalesce(delta -> 'stats', '[]'::jsonb)) > 200 THEN
    RAISE EXCEPTION 'delta is too large';
  END IF;

  INSERT INTO public.rate_con_page_stats AS t (kind, broker_key, pages, with_text, invoices)
  SELECT x.kind, x.broker_key, sum(x.pages), sum(x.with_text), sum(x.invoices)
  FROM jsonb_to_recordset(coalesce(delta -> 'stats', '[]'::jsonb))
    AS x(kind TEXT, broker_key TEXT, pages BIGINT, with_text BIGINT, invoices BIGINT)
  WHERE x.pages > 0 AND x.with_text >= 0 AND x.invoices >= 0
  GROUP BY x.kind, x.broker_key
  ON CONFLICT (kind, broker_key) DO UPDATE SET
    pages = t.pages + EXCLUDED.pages,
    with_text = t.with_text + EXCLUDED.with_text,
    invoices = t.invoices + EXCLUDED.invoices,
    updated_at = now();

  INSERT INTO public.rate_con_phrases AS t (kind, broker_key, phrase, pages, invoices)
  SELECT x.kind, x.broker_key, x.phrase, sum(x.pages), sum(x.invoices)
  FROM jsonb_to_recordset(coalesce(delta -> 'phrases', '[]'::jsonb))
    AS x(kind TEXT, broker_key TEXT, phrase TEXT, pages BIGINT, invoices BIGINT)
  WHERE x.pages > 0 AND x.invoices >= 0
  GROUP BY x.kind, x.broker_key, x.phrase
  ON CONFLICT (kind, broker_key, phrase) DO UPDATE SET
    pages = t.pages + EXCLUDED.pages,
    invoices = t.invoices + EXCLUDED.invoices,
    updated_at = now();

  INSERT INTO public.rate_con_positions AS t (kind, position, pages)
  SELECT x.kind, x.position, sum(x.pages)
  FROM jsonb_to_recordset(coalesce(delta -> 'positions', '[]'::jsonb))
    AS x(kind TEXT, position INTEGER, pages BIGINT)
  WHERE x.pages > 0
  GROUP BY x.kind, x.position
  ON CONFLICT (kind, position) DO UPDATE SET pages = t.pages + EXCLUDED.pages;

  INSERT INTO public.rate_con_layouts AS t (broker_key, layout, invoices)
  SELECT x.broker_key, x.layout, sum(x.invoices)
  FROM jsonb_to_recordset(coalesce(delta -> 'layouts', '[]'::jsonb))
    AS x(broker_key TEXT, layout TEXT, invoices BIGINT)
  WHERE x.invoices > 0
  GROUP BY x.broker_key, x.layout
  ON CONFLICT (broker_key, layout) DO UPDATE SET
    invoices = t.invoices + EXCLUDED.invoices,
    updated_at = now();
END;
$$;

ALTER TABLE public.rate_con_page_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_con_phrases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_con_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_con_layouts ENABLE ROW LEVEL SECURITY;

-- No deleting from the app.
REVOKE ALL ON public.rate_con_page_stats, public.rate_con_phrases, public.rate_con_positions, public.rate_con_layouts
  FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.rate_con_page_stats, public.rate_con_phrases, public.rate_con_positions, public.rate_con_layouts
  TO authenticated;
REVOKE ALL ON FUNCTION public.record_rate_con_samples(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_rate_con_samples(JSONB) TO authenticated;

DO $$
DECLARE
  one TEXT;
  team CONSTANT TEXT :=
    'NOT public.is_aaa_fuel_user() AND (public.is_platform_admin() OR public.effective_owner_id() IN (SELECT public.provisioned_owner_ids()))';
BEGIN
  FOREACH one IN ARRAY ARRAY['rate_con_page_stats', 'rate_con_phrases', 'rate_con_positions', 'rate_con_layouts'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', one || '_team', one);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (%s) WITH CHECK (%s)', one || '_team', one, team, team);
  END LOOP;
END;
$$;
