-- Posting a cancellation timed out (57014). Cheaper row-level security plus one-trip update.
-- Same access rules as before; auth.uid() and the team lookup are now computed once per query, not per row.

DROP POLICY IF EXISTS "client_insurance_select" ON public.client_insurance;
CREATE POLICY "client_insurance_select" ON public.client_insurance FOR SELECT
  USING (
    owner_id IN (SELECT public.linked_owner_ids())
    OR owner_id = (SELECT auth.uid())
    OR owner_id IN (SELECT tm.owner_id FROM public.team_members tm WHERE tm.member_id = (SELECT auth.uid()))
    OR owner_id IS NULL
  );

DROP POLICY IF EXISTS "client_insurance_update" ON public.client_insurance;
CREATE POLICY "client_insurance_update" ON public.client_insurance FOR UPDATE
  USING (
    owner_id = (SELECT auth.uid())
    OR owner_id IN (SELECT tm.owner_id FROM public.team_members tm WHERE tm.member_id = (SELECT auth.uid()))
    OR owner_id IS NULL
  )
  WITH CHECK (true);

DROP POLICY IF EXISTS "client_insurance_select_platform_admin" ON public.client_insurance;
CREATE POLICY "client_insurance_select_platform_admin" ON public.client_insurance
  FOR SELECT USING ((SELECT public.is_platform_admin()));

DROP POLICY IF EXISTS "client_insurance_update_platform_admin" ON public.client_insurance;
CREATE POLICY "client_insurance_update_platform_admin" ON public.client_insurance
  FOR UPDATE
  USING ((SELECT public.is_platform_admin()))
  WITH CHECK ((SELECT public.is_platform_admin()));

CREATE INDEX IF NOT EXISTS idx_team_members_member_id ON public.team_members (member_id);

-- One call: update the record to cancellation and write the audit row. Checks access itself.
CREATE OR REPLACE FUNCTION public.post_client_cancellation(p_id bigint, p_date date)
RETURNS public.client_insurance
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  rec public.client_insurance;
  uid uuid := auth.uid();
BEGIN
  SELECT * INTO rec FROM public.client_insurance WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Client insurance record not found';
  END IF;

  IF NOT (
    rec.owner_id IS NULL
    OR rec.owner_id = uid
    OR EXISTS (SELECT 1 FROM public.team_members tm WHERE tm.member_id = uid AND tm.owner_id = rec.owner_id)
    OR public.is_platform_admin()
  ) THEN
    RAISE EXCEPTION 'Not allowed to update this record';
  END IF;

  UPDATE public.client_insurance
     SET status = 'cancellation', expiration_date = p_date, last_cancellation_date = p_date
   WHERE id = p_id
   RETURNING * INTO rec;

  INSERT INTO public.client_insurance_cancellation_audit (client_insurance_id, cancellation_date)
  VALUES (p_id, p_date);

  RETURN rec;
END;
$$;

REVOKE ALL ON FUNCTION public.post_client_cancellation(bigint, date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.post_client_cancellation(bigint, date) TO authenticated;
