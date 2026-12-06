-- Daily summary: one switch for the morning run. OFF by default.
-- Turn it on or off in the Supabase table editor (client_summary_settings.daily_enabled) or from the Daily summary page (super admin).
-- Manual "Run now" is not affected. Safe to run again.

CREATE TABLE IF NOT EXISTS public.client_summary_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  daily_enabled BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.client_summary_settings (id, daily_enabled) VALUES (1, false) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.client_summary_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_summary_settings FROM anon, authenticated;
GRANT SELECT ON public.client_summary_settings TO authenticated;
DROP POLICY IF EXISTS client_summary_settings_read ON public.client_summary_settings;
CREATE POLICY client_summary_settings_read ON public.client_summary_settings FOR SELECT TO authenticated USING (true);

NOTIFY pgrst, 'reload schema';
