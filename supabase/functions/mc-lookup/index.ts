/**
 * Broker MC lookup for the team: one MC number, read from Compass, TruFunding and Factors Network (credit rating,
 * score, average days to pay, notes). Signed-in people only; the three logins are secrets of this function:
 * COMPASS_EMAIL / COMPASS_PASSWORD, TRUFUNDING_USERNAME / TRUFUNDING_PASSWORD, FACTORSNETWORK_USERNAME / FACTORSNETWORK_PASSWORD.
 * Answers { mc, queriedAt, sources: [{ source, ok, error?, results }] } so the team sees which source answered.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { resolveCaller } from '../_shared/portalAccess.ts';
import { runMcCreditSource, type McCreditSource } from '../_shared/mcCreditSources.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const normalizeMc = (input: string) => input.replace(/^MC\s*/i, '').replace(/\D/g, '');

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const caller = await resolveCaller(req, admin);
    if (!caller) return json({ error: 'Sign in to use the MC lookup.' }, 401);

    const body = (await req.json().catch(() => ({}))) as { mc?: string; source?: string };
    const mc = normalizeMc(String(body.mc ?? ''));
    if (!mc || mc.length > 8) return json({ error: 'Enter an MC number.' }, 400);

    const all: McCreditSource[] = ['compass', 'trufunding', 'factorsnetwork'];
    // The page asks for one source per call so the quick ones show while the slow one is still being read.
    const wanted = all.filter((s) => !body.source || s === body.source);
    if (!wanted.length) return json({ error: 'Unknown source.' }, 400);
    const sources = await Promise.all(wanted.map((s) => runMcCreditSource(s, mc)));
    return json({ mc, queriedAt: new Date().toISOString(), sources });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'MC lookup failed.' }, 500);
  }
});
