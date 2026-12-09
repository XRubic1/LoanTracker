-- Super Admin "Automatic runs" tab: lets the aging-invoices function read the schedule (pg_cron) and its recent runs.
-- Safe to run again. Only the service role can call it; the function checks the caller is a platform admin first.
-- Note: for jobs that call an edge function through pg_net, "succeeded" means the request was sent, not that the function
-- finished its work; the function's own run log (aging_sync_runs) holds the real outcome.

CREATE OR REPLACE FUNCTION public.admin_cron_overview()
RETURNS TABLE (
  jobid BIGINT,
  jobname TEXT,
  schedule TEXT,
  active BOOLEAN,
  last_start TIMESTAMPTZ,
  last_end TIMESTAMPTZ,
  last_status TEXT,
  last_message TEXT,
  runs_24h INTEGER,
  failed_24h INTEGER
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = cron, public
AS $$
  SELECT j.jobid, j.jobname::text, j.schedule::text, j.active,
         l.start_time, l.end_time, l.status::text, left(l.return_message, 300),
         (SELECT count(*)::int FROM cron.job_run_details d WHERE d.jobid = j.jobid AND d.start_time > now() - interval '24 hours'),
         (SELECT count(*)::int FROM cron.job_run_details d WHERE d.jobid = j.jobid AND d.start_time > now() - interval '24 hours' AND d.status = 'failed')
  FROM cron.job j
  LEFT JOIN LATERAL (SELECT * FROM cron.job_run_details d WHERE d.jobid = j.jobid ORDER BY d.start_time DESC LIMIT 1) l ON true
  ORDER BY j.jobname;
$$;

REVOKE ALL ON FUNCTION public.admin_cron_overview() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_cron_overview() TO service_role;

NOTIFY pgrst, 'reload schema';
