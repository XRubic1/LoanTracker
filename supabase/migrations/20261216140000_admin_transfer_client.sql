-- Super Admin: move a client from one team to another, with everything written under it: loans, reserves, insurance,
-- AAA rows, the Clients-list record, worksheet batches, portal logins and what was synced through them.
-- Works on the name, as the merge does, because a client can exist without a Clients-list record. Safe to run again.
CREATE OR REPLACE FUNCTION public.admin_transfer_client(p_from UUID, p_to UUID, p_name TEXT)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT := lower(btrim(coalesce(p_name, '')));
  v_clients BIGINT[];
  v_accounts BIGINT[];
  t TEXT;
  n INT;
  moved jsonb := '{}';
BEGIN
  IF NOT public.is_platform_admin() THEN
    RAISE EXCEPTION 'platform admins only';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from = p_to OR v_name = '' THEN
    RAISE EXCEPTION 'pick a client and a different team';
  END IF;
  -- Nothing is mixed into a client the other team already has.
  IF EXISTS (SELECT 1 FROM public.clients WHERE owner_id = p_to AND lower(btrim(name)) = v_name)
    OR EXISTS (SELECT 1 FROM public.loans WHERE owner_id = p_to AND lower(btrim(client)) = v_name)
    OR EXISTS (SELECT 1 FROM public.reserves WHERE owner_id = p_to AND lower(btrim(client)) = v_name)
  THEN
    RAISE EXCEPTION 'that team already has a client with this name';
  END IF;

  SELECT coalesce(array_agg(id), '{}') INTO v_clients FROM public.clients WHERE owner_id = p_from AND lower(btrim(name)) = v_name;
  SELECT coalesce(array_agg(id), '{}') INTO v_accounts FROM public.portal_upload_accounts
    WHERE owner_id = p_from AND (client_id = ANY (v_clients) OR lower(btrim(label)) = v_name);

  FOREACH t IN ARRAY ARRAY['loans', 'reserves', 'client_insurance', 'aaa_dues', 'aaa_payments'] LOOP
    EXECUTE format('UPDATE public.%I SET owner_id = $1 WHERE owner_id = $2 AND lower(btrim(client)) = $3', t) USING p_to, p_from, v_name;
    GET DIAGNOSTICS n = ROW_COUNT;
    moved := moved || jsonb_build_object(t, n);
  END LOOP;

  UPDATE public.clients SET owner_id = p_to WHERE id = ANY (v_clients);
  UPDATE public.worksheet_entries SET owner_id = p_to WHERE client_id = ANY (v_clients);
  GET DIAGNOSTICS n = ROW_COUNT;
  moved := moved || jsonb_build_object('batches', n);
  UPDATE public.portal_upload_accounts SET owner_id = p_to WHERE id = ANY (v_accounts);
  moved := moved || jsonb_build_object('logins', coalesce(array_length(v_accounts, 1), 0));

  -- Every table that files rows under a login and a team.
  FOR t IN
    SELECT a.table_name FROM information_schema.columns a
    JOIN information_schema.columns o ON o.table_schema = a.table_schema AND o.table_name = a.table_name AND o.column_name = 'owner_id'
    WHERE a.table_schema = 'public' AND a.column_name = 'account_id'
  LOOP
    EXECUTE format('UPDATE public.%I SET owner_id = $1 WHERE account_id = ANY ($2) AND owner_id = $3', t) USING p_to, v_accounts, p_from;
  END LOOP;

  -- Invoice categories belong to a team: keep those the new team has under the same name, drop the rest.
  UPDATE public.invoice_category_links l SET category_id = theirs.id
    FROM public.invoice_categories mine, public.invoice_categories theirs
    WHERE l.account_id = ANY (v_accounts) AND mine.id = l.category_id AND mine.owner_id = p_from
      AND theirs.owner_id = p_to AND theirs.archived_at IS NULL AND lower(btrim(theirs.name)) = lower(btrim(mine.name));
  DELETE FROM public.invoice_category_links l USING public.invoice_categories c
    WHERE l.account_id = ANY (v_accounts) AND c.id = l.category_id AND c.owner_id = p_from;

  RETURN moved;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_transfer_client(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_transfer_client(UUID, UUID, TEXT) TO authenticated;
