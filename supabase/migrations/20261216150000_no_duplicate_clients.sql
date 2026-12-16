-- A client is created once, across all teams: "Adams Express", "ADAMS EXPRESS LLC" and "Adams Express, Inc." are one
-- name. Only new clients and renames are checked, so duplicates already there keep working. Safe to run again.
CREATE OR REPLACE FUNCTION public.client_name_key(p_name TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT btrim(regexp_replace(
    regexp_replace(regexp_replace(lower(coalesce(p_name, '')), '[.'']', '', 'g'), '[^a-z0-9]+', ' ', 'g'),
    '\m(llc|inc|incorporated|corp|corporation|co|ltd)\M', '', 'g'), ' ');
$$;

CREATE OR REPLACE FUNCTION public.refuse_duplicate_client()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_key TEXT := regexp_replace(public.client_name_key(NEW.name), '\s+', ' ', 'g');
  v_team TEXT;
  v_name TEXT;
BEGIN
  IF v_key = '' OR (TG_OP = 'UPDATE' AND v_key = regexp_replace(public.client_name_key(OLD.name), '\s+', ' ', 'g')) THEN
    RETURN NEW;
  END IF;
  SELECT c.name, co.name INTO v_name, v_team
    FROM public.clients c LEFT JOIN public.companies co ON co.owner_id = c.owner_id
    WHERE c.id IS DISTINCT FROM NEW.id AND regexp_replace(public.client_name_key(c.name), '\s+', ' ', 'g') = v_key
    LIMIT 1;
  IF v_name IS NOT NULL THEN
    RAISE EXCEPTION 'The client "%" already exists%. Ask a super admin to move it to your team instead of adding it again.',
      v_name, CASE WHEN v_team IS NULL THEN '' ELSE ' in ' || v_team END;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS clients_no_duplicates ON public.clients;
CREATE TRIGGER clients_no_duplicates BEFORE INSERT OR UPDATE OF name ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.refuse_duplicate_client();
