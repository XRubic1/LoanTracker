-- Collectors (the Collection brokers tab) could not read the FactorSoft broker records: the read rule allowed only
-- platform admins and provisioned team owners, so their Brokers page showed no credit, limits or emails.
-- Read only; writes still go through the lookup function. Safe to run again.
ALTER POLICY broker_factorsoft_team_read ON public.broker_factorsoft
  USING (
    NOT (SELECT public.is_aaa_fuel_user())
    AND (
      (SELECT public.is_platform_admin())
      OR (SELECT public.is_collector())
      OR (SELECT public.effective_owner_id()) IN (SELECT public.provisioned_owner_ids())
    )
  );
