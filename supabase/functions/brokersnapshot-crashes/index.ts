/**
 * Accident check for Client Insurance. Reads each client's recent crashes from BrokerSnapshot's Crashes data and
 * answers with a summary per USDOT number (counts, fatal crashes, the newest crashes).
 *
 * Up to 100 USDOT numbers go in ONE request (comma-separated), not one request per client; see _shared/brokersnapshotCrashes.ts.
 *
 * Signed-in people only. Body: { dots: string[] }. Only USDOT numbers on the caller's own Client Insurance rows are read.
 * Secret: BROKERSNAPSHOT_API_TOKEN (the same one the insurance sync uses).
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { resolveCaller } from '../_shared/portalAccess.ts';
import { checkCrashes, saveCrashChecks } from '../_shared/brokersnapshotCrashes.ts';
import { CRASH_BATCH_SIZE, cleanDot } from '../../../src/lib/crashSummary.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const token = Deno.env.get('BROKERSNAPSHOT_API_TOKEN');
    if (!token) return json({ error: 'BROKERSNAPSHOT_API_TOKEN is not set up on Supabase.' }, 500);
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const caller = await resolveCaller(req, admin);
    if (!caller) return json({ error: 'Sign in to check accidents.' }, 401);

    const body = (await req.json().catch(() => ({}))) as { dots?: unknown };
    const asked = [...new Set((Array.isArray(body.dots) ? body.dots : []).map(cleanDot).filter(Boolean))];
    if (asked.length === 0) return json({ error: 'No USDOT numbers to check.' }, 400);
    if (asked.length > CRASH_BATCH_SIZE) return json({ error: `Send at most ${CRASH_BATCH_SIZE} USDOT numbers at a time.` }, 400);

    // Only this company's own clients: nobody can spend the API allowance on arbitrary numbers.
    const { data: owned } = await admin.from('client_insurance').select('dot').eq('owner_id', caller.ownerId);
    const mine = new Set(((owned ?? []) as { dot: string | null }[]).map((r) => cleanDot(r.dot)));
    const dots = asked.filter((d) => mine.has(d));
    if (dots.length === 0) return json({ error: 'None of those USDOT numbers are on your Client Insurance list.' }, 403);

    const today = todayEt();
    const check = await checkCrashes(token, dots, today);
    // Keep the result so the MOTUS tab and the dashboard show fatal accidents too; a problem saving must not hide the answer.
    let saveError: string | null = null;
    try {
      await saveCrashChecks(admin, caller.ownerId, dots, check.results);
    } catch (err) {
      saveError = err instanceof Error ? err.message : 'Could not save the result.';
    }
    return json({ ok: true, checkedAt: new Date().toISOString(), from: check.from, to: today, mode: check.mode, apiCalls: check.apiCalls, results: check.results, saveError });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Something went wrong.' }, 500);
  }
});
