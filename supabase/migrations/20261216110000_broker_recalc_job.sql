-- "Recalculate all" on the Brokers page: one shared job that the aging-invoices function works through on the server,
-- so it carries on when the person who started it leaves, and everyone sees how far it is. One row only.
CREATE TABLE IF NOT EXISTS public.broker_recalc_job (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'done')),
  run_id UUID,
  phase TEXT NOT NULL DEFAULT 'clients',
  queue BIGINT[] NOT NULL DEFAULT '{}',
  total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  brokers_left INTEGER,
  started_by TEXT,
  started_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  lease_until TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
-- Read and written by the function only.
ALTER TABLE public.broker_recalc_job ENABLE ROW LEVEL SECURITY;
INSERT INTO public.broker_recalc_job (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
