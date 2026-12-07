-- Super Admin: merge a duplicate client into the one to keep (same team only).
-- Loans, reserves, insurance and AAA rows written under the duplicate's name move to the kept name, worksheet entries and
-- the web login move to the kept client, empty details on the kept client are filled from the duplicate, then the duplicate is removed.
CREATE OR REPLACE FUNCTION public.admin_merge_clients(p_keep BIGINT, p_drop BIGINT)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  k public.clients%ROWTYPE;
  d public.clients%ROWTYPE;
  n_loans INT;
  n_reserves INT;
  n_ins INT;
  n_dues INT;
  n_pay INT;
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'platform admins only';
  END IF;
  SELECT * INTO k FROM public.clients WHERE id = p_keep;
  SELECT * INTO d FROM public.clients WHERE id = p_drop;
  IF k.id IS NULL OR d.id IS NULL OR k.id = d.id THEN
    RAISE EXCEPTION 'pick two different clients';
  END IF;
  IF k.owner_id IS DISTINCT FROM d.owner_id THEN
    RAISE EXCEPTION 'these clients belong to different teams';
  END IF;
  IF EXISTS (SELECT 1 FROM public.portal_upload_accounts WHERE client_id = k.id)
     AND EXISTS (SELECT 1 FROM public.portal_upload_accounts WHERE client_id = d.id) THEN
    RAISE EXCEPTION 'both clients have a web login; remove one of them first';
  END IF;

  UPDATE public.loans SET client = k.name
    WHERE owner_id IS NOT DISTINCT FROM d.owner_id AND lower(btrim(client)) = lower(btrim(d.name));
  GET DIAGNOSTICS n_loans = ROW_COUNT;
  UPDATE public.reserves SET client = k.name
    WHERE owner_id IS NOT DISTINCT FROM d.owner_id AND lower(btrim(client)) = lower(btrim(d.name));
  GET DIAGNOSTICS n_reserves = ROW_COUNT;
  UPDATE public.client_insurance SET client = k.name
    WHERE owner_id IS NOT DISTINCT FROM d.owner_id AND lower(btrim(client)) = lower(btrim(d.name));
  GET DIAGNOSTICS n_ins = ROW_COUNT;
  UPDATE public.aaa_dues SET client = k.name
    WHERE owner_id IS NOT DISTINCT FROM d.owner_id AND lower(btrim(client)) = lower(btrim(d.name));
  GET DIAGNOSTICS n_dues = ROW_COUNT;
  UPDATE public.aaa_payments SET client = k.name
    WHERE owner_id IS NOT DISTINCT FROM d.owner_id AND lower(btrim(client)) = lower(btrim(d.name));
  GET DIAGNOSTICS n_pay = ROW_COUNT;

  UPDATE public.worksheet_entries SET client_id = k.id WHERE client_id = d.id;
  UPDATE public.portal_upload_accounts SET client_id = k.id WHERE client_id = d.id;

  UPDATE public.clients SET
    email = COALESCE(NULLIF(btrim(k.email), ''), d.email),
    warning_note = COALESCE(NULLIF(btrim(k.warning_note), ''), d.warning_note),
    expenses = COALESCE(k.expenses, d.expenses),
    started_date = COALESCE(k.started_date, d.started_date)
  WHERE id = k.id;

  DELETE FROM public.clients WHERE id = d.id;

  RETURN jsonb_build_object('loans', n_loans, 'reserves', n_reserves, 'insurance', n_ins, 'fuel_dues', n_dues, 'fuel_payments', n_pay);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_merge_clients(BIGINT, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_merge_clients(BIGINT, BIGINT) TO authenticated;
