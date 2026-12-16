-- The signed-in person's teammates (the account owner and the members), for the CC line of emails to clients.
-- A member may only read their own team_members row, so the list comes from this function. Safe to run again.
CREATE OR REPLACE FUNCTION public.my_team_emails()
RETURNS TABLE (email TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT t.email
  FROM (
    SELECT lower(u.email)::TEXT AS email FROM auth.users u WHERE u.id = public.effective_owner_id()
    UNION
    SELECT lower(m.email)::TEXT FROM public.team_members m WHERE m.owner_id = public.effective_owner_id()
  ) t
  WHERE auth.uid() IS NOT NULL AND t.email IS DISTINCT FROM lower(public.current_user_email())
  ORDER BY t.email;
$$;

REVOKE ALL ON FUNCTION public.my_team_emails() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_team_emails() TO authenticated;
