-- Collections department: who works which brokers. A person gets every broker starting with their letters, plus brokers
-- added by name, minus brokers removed. A broker added by name to someone is theirs alone, whatever others' letters say.
CREATE TABLE IF NOT EXISTS public.collection_assignments (
  email TEXT PRIMARY KEY,
  team TEXT NOT NULL,
  letters TEXT NOT NULL DEFAULT '',
  added TEXT[] NOT NULL DEFAULT '{}',
  removed TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.collection_assignments ENABLE ROW LEVEL SECURITY;

-- A policy on a table cannot read that table itself, hence the function.
CREATE OR REPLACE FUNCTION public.is_collector()
RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.collection_assignments
    WHERE lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$ LANGUAGE sql SECURITY DEFINER STABLE;

-- Collectors read everyone's rows (a broker named for a colleague leaves their own list); only platform admins change them.
CREATE POLICY "collection_assignments_select" ON public.collection_assignments
  FOR SELECT USING (public.is_platform_admin() OR public.is_collector());
CREATE POLICY "collection_assignments_insert" ON public.collection_assignments
  FOR INSERT WITH CHECK (public.is_platform_admin());
CREATE POLICY "collection_assignments_update" ON public.collection_assignments
  FOR UPDATE USING (public.is_platform_admin()) WITH CHECK (public.is_platform_admin());
CREATE POLICY "collection_assignments_delete" ON public.collection_assignments
  FOR DELETE USING (public.is_platform_admin());
