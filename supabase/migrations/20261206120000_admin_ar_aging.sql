-- Super Admin dashboard: A/R aging. The daily check now saves, per client, how much open A/R is current, over 45 and over 60 days old;
-- admin_ar_sales() returns it with each client's latest A/R, credit limit, reserves and recent sales (platform admins only).
ALTER TABLE public.client_analysis_daily
  ADD COLUMN IF NOT EXISTS aging_current NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS aging_over_45 NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS aging_over_60 NUMERIC(14, 2);

-- A function (not a table policy) so the saved portal logins in portal_upload_accounts are never exposed.
CREATE OR REPLACE FUNCTION public.admin_ar_sales()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'platform admins only';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'account_id', a.id,
      'owner_id', a.owner_id,
      'client_id', a.client_id,
      'label', a.label,
      'day', l.day,
      'ar_balance', l.ar_balance,
      'ar_30d_ago', p.ar_balance,
      'credit_limit', l.credit_limit,
      'cash_reserves', l.cash_reserves,
      'escrow_reserves', l.escrow_reserves,
      'total_loan', l.total_loan,
      'aging_day', g.day,
      'aging_current', g.aging_current,
      'aging_over_45', g.aging_over_45,
      'aging_over_60', g.aging_over_60,
      'months', COALESCE(ms.months, '[]'::jsonb)
    ))
    FROM public.portal_upload_accounts a
    LEFT JOIN LATERAL (
      SELECT day, ar_balance, credit_limit, cash_reserves, escrow_reserves, total_loan
      FROM public.client_analysis_daily WHERE account_id = a.id ORDER BY day DESC LIMIT 1
    ) l ON true
    LEFT JOIN LATERAL (
      SELECT day, aging_current, aging_over_45, aging_over_60
      FROM public.client_analysis_daily WHERE account_id = a.id AND aging_current IS NOT NULL ORDER BY day DESC LIMIT 1
    ) g ON true
    LEFT JOIN LATERAL (
      SELECT ar_balance FROM public.client_analysis_daily
      WHERE account_id = a.id AND l.day IS NOT NULL AND day <= l.day - 30 ORDER BY day DESC LIMIT 1
    ) p ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('month', m.month, 'sales', m.sales, 'invoice_count', m.invoice_count) ORDER BY m.month DESC) AS months
      FROM (SELECT month, sales, invoice_count FROM public.client_analysis_months WHERE account_id = a.id ORDER BY month DESC LIMIT 4) m
    ) ms ON true
  ), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_ar_sales() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_ar_sales() TO authenticated;
