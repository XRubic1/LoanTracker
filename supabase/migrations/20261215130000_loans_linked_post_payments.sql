-- A linked team may post payments on the loans of the teams it is linked to (it could already read them).
-- It may change only the payment fields: any other change to a loan it does not own is refused by the guard below,
-- and it cannot delete a loan or move it to another owner.

DROP POLICY IF EXISTS "loans_update_linked" ON public.loans;
CREATE POLICY "loans_update_linked" ON public.loans FOR UPDATE
  USING (owner_id IN (SELECT public.linked_owner_ids()) AND public.tenant_writes_allowed())
  WITH CHECK (owner_id IN (SELECT public.linked_owner_ids()) AND public.tenant_writes_allowed());

CREATE OR REPLACE FUNCTION public.loans_linked_guard()
RETURNS trigger AS $$
DECLARE
  own boolean;
  payment_fields text[] := ARRAY['paid_count', 'total_installments', 'payment_dates', 'payment_notes', 'payment_amounts', 'installment_payments', 'partial_paid_amount', 'updated_at'];
BEGIN
  -- The server's own jobs (no signed-in user) and platform admins are not limited.
  IF auth.uid() IS NULL OR public.is_platform_admin() THEN
    RETURN NEW;
  END IF;
  own := OLD.owner_id IS NULL
    OR OLD.owner_id = auth.uid()
    OR OLD.owner_id IN (SELECT t.owner_id FROM public.team_members t WHERE t.member_id = auth.uid());
  IF own THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - payment_fields) IS DISTINCT FROM (to_jsonb(OLD) - payment_fields) THEN
    RAISE EXCEPTION 'A linked team can post payments on this loan but cannot change anything else on it.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS loans_linked_guard ON public.loans;
CREATE TRIGGER loans_linked_guard BEFORE UPDATE ON public.loans FOR EACH ROW EXECUTE FUNCTION public.loans_linked_guard();
