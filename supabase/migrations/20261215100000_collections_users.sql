-- Collections department: people who see EVERY team's clients and brokers in Broker Risk (and can sync/recalculate them),
-- without being platform super admins. Managed by platform admins in Super Admin.
CREATE TABLE IF NOT EXISTS public.collections_users (
  email TEXT PRIMARY KEY,
  added_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.collections_users ENABLE ROW LEVEL SECURITY;

CREATE POLICY "collections_users_select" ON public.collections_users
  FOR SELECT USING (public.is_platform_admin());
CREATE POLICY "collections_users_insert" ON public.collections_users
  FOR INSERT WITH CHECK (public.is_platform_admin());
CREATE POLICY "collections_users_delete" ON public.collections_users
  FOR DELETE USING (public.is_platform_admin());
