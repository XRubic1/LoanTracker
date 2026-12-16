-- Users page: add a team member or correct one's email. An email that is in another team is moved here, after the
-- person confirms. Team admins and super admins are never moved. Safe to run again.
CREATE OR REPLACE FUNCTION public.set_team_member(p_email TEXT, p_old_email TEXT DEFAULT NULL, p_move BOOLEAN DEFAULT false)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner UUID := auth.uid();
  v_new TEXT := lower(btrim(coalesce(p_email, '')));
  v_old TEXT := lower(btrim(coalesce(p_old_email, '')));
  v_uid UUID;
  v_pages public.team_members.allowed_pages%TYPE;
  v_elsewhere BOOLEAN;
BEGIN
  IF v_owner IS NULL OR public.effective_owner_id() <> v_owner THEN
    RAISE EXCEPTION 'Only the account owner can manage users.';
  END IF;
  IF v_new !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Enter a valid email address.';
  END IF;
  IF v_new = lower(public.current_user_email()) THEN
    RAISE EXCEPTION 'That is your own email.';
  END IF;
  IF v_old <> '' AND NOT EXISTS (SELECT 1 FROM public.team_members WHERE owner_id = v_owner AND lower(email) = v_old) THEN
    RAISE EXCEPTION 'That user is no longer on your team.';
  END IF;
  IF v_new <> v_old AND EXISTS (SELECT 1 FROM public.team_members WHERE owner_id = v_owner AND lower(email) = v_new) THEN
    RAISE EXCEPTION 'That email is already on your team.';
  END IF;

  SELECT id INTO v_uid FROM auth.users WHERE lower(email) = v_new LIMIT 1;

  -- A super admin, or the admin of a team (their company, a pending admin invite, or members of their own).
  IF EXISTS (SELECT 1 FROM public.platform_admins WHERE lower(email) = v_new)
    OR EXISTS (SELECT 1 FROM public.companies WHERE owner_id = v_uid)
    OR EXISTS (SELECT 1 FROM public.company_invites WHERE lower(email) = v_new AND role = 'team_admin')
    OR EXISTS (SELECT 1 FROM public.team_members WHERE owner_id = v_uid)
  THEN
    RETURN 'admin';
  END IF;

  v_elsewhere := EXISTS (SELECT 1 FROM public.team_members WHERE owner_id <> v_owner AND (lower(email) = v_new OR member_id = v_uid))
    OR EXISTS (SELECT 1 FROM public.company_invites i JOIN public.companies c ON c.id = i.company_id
               WHERE lower(i.email) = v_new AND i.role = 'member' AND i.claimed_at IS NULL AND c.owner_id IS DISTINCT FROM v_owner);
  IF v_elsewhere THEN
    IF NOT (public.is_platform_admin() OR EXISTS (SELECT 1 FROM public.companies WHERE owner_id = v_owner)) THEN
      RAISE EXCEPTION 'That email is in another team. Only a company admin can move it.';
    END IF;
    IF NOT p_move THEN
      RETURN 'other_team';
    END IF;
    DELETE FROM public.team_members WHERE owner_id <> v_owner AND (lower(email) = v_new OR member_id = v_uid);
    DELETE FROM public.company_invites i USING public.companies c
      WHERE c.id = i.company_id AND lower(i.email) = v_new AND i.role = 'member' AND i.claimed_at IS NULL AND c.owner_id IS DISTINCT FROM v_owner;
  END IF;

  IF v_old <> '' THEN
    SELECT allowed_pages INTO v_pages FROM public.team_members WHERE owner_id = v_owner AND lower(email) = v_old;
    DELETE FROM public.team_members WHERE owner_id = v_owner AND lower(email) = v_old;
    INSERT INTO public.team_members (owner_id, email, member_id, allowed_pages) VALUES (v_owner, v_new, v_uid, v_pages);
  ELSE
    -- A new member starts with the Loans tab only.
    v_pages := '["loans"]';
    INSERT INTO public.team_members (owner_id, email, member_id, allowed_pages) VALUES (v_owner, v_new, v_uid, v_pages);
  END IF;
  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.set_team_member(TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_team_member(TEXT, TEXT, BOOLEAN) TO authenticated;
