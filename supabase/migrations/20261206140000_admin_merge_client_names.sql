-- Super Admin: merge one client name into another for a team. Works on names, because a client can exist only as the
-- name written on loans/reserves/insurance/fuel, with no Clients-list record. Where Clients-list records exist they are joined too.
CREATE OR REPLACE FUNCTION public.admin_merge_client_names(p_owner UUID, p_keep TEXT, p_drop TEXT)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  k public.clients%ROWTYPE;
  d public.clients%ROWTYPE;
  keep_name TEXT;
  n_loans INT;
  n_reserves INT;
  n_ins INT;
  n_dues INT;
  n_pay INT;
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'platform admins only';
  END IF;
  IF btrim(coalesce(p_keep, '')) = '' OR btrim(coalesce(p_drop, '')) = '' OR lower(btrim(p_keep)) = lower(btrim(p_drop)) THEN
    RAISE EXCEPTION 'pick two different clients';
  END IF;

  SELECT * INTO k FROM public.clients WHERE owner_id = p_owner AND lower(btrim(name)) = lower(btrim(p_keep)) LIMIT 1;
  SELECT * INTO d FROM public.clients WHERE owner_id = p_owner AND lower(btrim(name)) = lower(btrim(p_drop)) LIMIT 1;
  keep_name := coalesce(k.name, btrim(p_keep));

  IF k.id IS NOT NULL AND d.id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.portal_upload_accounts WHERE client_id = k.id)
     AND EXISTS (SELECT 1 FROM public.portal_upload_accounts WHERE client_id = d.id) THEN
    RAISE EXCEPTION 'both clients have a web login; remove one of them first';
  END IF;

  UPDATE public.loans SET client = keep_name WHERE owner_id = p_owner AND lower(btrim(client)) = lower(btrim(p_drop));
  GET DIAGNOSTICS n_loans = ROW_COUNT;
  UPDATE public.reserves SET client = keep_name WHERE owner_id = p_owner AND lower(btrim(client)) = lower(btrim(p_drop));
  GET DIAGNOSTICS n_reserves = ROW_COUNT;
  UPDATE public.client_insurance SET client = keep_name WHERE owner_id = p_owner AND lower(btrim(client)) = lower(btrim(p_drop));
  GET DIAGNOSTICS n_ins = ROW_COUNT;
  UPDATE public.aaa_dues SET client = keep_name WHERE owner_id = p_owner AND lower(btrim(client)) = lower(btrim(p_drop));
  GET DIAGNOSTICS n_dues = ROW_COUNT;
  UPDATE public.aaa_payments SET client = keep_name WHERE owner_id = p_owner AND lower(btrim(client)) = lower(btrim(p_drop));
  GET DIAGNOSTICS n_pay = ROW_COUNT;

  IF d.id IS NOT NULL AND k.id IS NOT NULL THEN
    UPDATE public.worksheet_entries SET client_id = k.id WHERE client_id = d.id;
    UPDATE public.portal_upload_accounts SET client_id = k.id WHERE client_id = d.id;
    UPDATE public.clients SET
      email = COALESCE(NULLIF(btrim(k.email), ''), d.email),
      warning_note = COALESCE(NULLIF(btrim(k.warning_note), ''), d.warning_note),
      expenses = COALESCE(k.expenses, d.expenses),
      started_date = COALESCE(k.started_date, d.started_date)
    WHERE id = k.id;
    DELETE FROM public.clients WHERE id = d.id;
  ELSIF d.id IS NOT NULL THEN
    -- Only the duplicate has a Clients-list record: it becomes the kept name.
    UPDATE public.clients SET name = keep_name WHERE id = d.id;
  END IF;

  RETURN jsonb_build_object('loans', n_loans, 'reserves', n_reserves, 'insurance', n_ins, 'fuel_dues', n_dues, 'fuel_payments', n_pay);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_merge_client_names(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_merge_client_names(UUID, TEXT, TEXT) TO authenticated;
