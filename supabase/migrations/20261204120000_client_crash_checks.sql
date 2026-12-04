-- Latest accident check for each client's USDOT number, written by the daily MOTUS check (motus-daily-sync) from
-- BrokerSnapshot's Crashes data. The MOTUS tab reads it to warn when a client has a fatal accident.
CREATE TABLE IF NOT EXISTS public.client_crash_checks (
  owner_id UUID NOT NULL,
  dot TEXT NOT NULL,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Crashes in the last 6 months.
  total INTEGER NOT NULL DEFAULT 0,
  fatal_crashes INTEGER NOT NULL DEFAULT 0,
  fatalities INTEGER NOT NULL DEFAULT 0,
  injuries INTEGER NOT NULL DEFAULT 0,
  last_crash_date DATE,
  -- Fatal crashes found by the check before this one, so a new one can be pointed out.
  previous_fatal_crashes INTEGER NOT NULL DEFAULT 0,
  -- Fatal crashes first, then the newest others (the CrashSummary of src/lib/crashSummary.ts).
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (owner_id, dot)
);

ALTER TABLE public.client_crash_checks ENABLE ROW LEVEL SECURITY;

-- Same visibility as Client Insurance: the owner and the owner's team. Only the edge function (service role) writes.
CREATE POLICY "client_crash_checks_select" ON public.client_crash_checks FOR SELECT
  USING (
    owner_id = auth.uid()
    OR owner_id IN (SELECT owner_id FROM public.team_members WHERE member_id = auth.uid())
  );
REVOKE INSERT, UPDATE, DELETE ON public.client_crash_checks FROM anon, authenticated;
