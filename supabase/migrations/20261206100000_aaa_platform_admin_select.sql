-- Platform admins can read every team's AAA fuel dues and payments (read-only) for the Super Admin dashboard.
DROP POLICY IF EXISTS "aaa_dues_select_platform_admin" ON public.aaa_dues;
CREATE POLICY "aaa_dues_select_platform_admin" ON public.aaa_dues FOR SELECT
  USING (public.is_platform_admin());

DROP POLICY IF EXISTS "aaa_payments_select_platform_admin" ON public.aaa_payments;
CREATE POLICY "aaa_payments_select_platform_admin" ON public.aaa_payments FOR SELECT
  USING (public.is_platform_admin());
