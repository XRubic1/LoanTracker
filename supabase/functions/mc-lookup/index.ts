/**
 * Broker MC lookup for the team: one MC number, read from Compass, TruFunding and Factors Network (credit rating,
 * score, average days to pay, notes). Signed-in people only; the three logins are secrets of this function:
 * COMPASS_EMAIL / COMPASS_PASSWORD, TRUFUNDING_USERNAME / TRUFUNDING_PASSWORD, FACTORSNETWORK_USERNAME / FACTORSNETWORK_PASSWORD.
 * Answers { mc, queriedAt, sources: [{ source, ok, error?, results }] } so the team sees which source answered.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { resolveCaller } from '../_shared/portalAccess.ts';
import { readBrokersByName } from '../_shared/truBrokerBulk.ts';
import { invoiceKeyOf } from '../../../src/lib/invoiceKey.ts';
import { runMcCreditSource, type KeptBroker, type McCreditSource } from '../_shared/mcCreditSources.ts';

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

    const body = (await req.json().catch(() => ({}))) as { mc?: string; source?: string; names?: unknown };

    // The Brokers page fills its records a few brokers at a time, by name.
    if (Array.isArray(body.names)) {
      const names = [...new Set(body.names.map((n) => String(n ?? '').trim()).filter((n) => n && n.length <= 200))].slice(0, 12);
      if (!names.length) return json({ saved: 0, missing: [], ambiguous: [], failed: [] });
      // FactorSoft's own keys on this broker's invoices, the most billed first: they say which record is meant
      // when several share the name.
      const billedKeys = async (name: string) => {
        const { data } = await admin.from('broker_credit_invoices').select('debtor_key').eq('broker_key', invoiceKeyOf(name)).not('debtor_key', 'is', null).order('purchase_date', { ascending: false, nullsFirst: false }).limit(1000);
        const count = new Map<number, number>();
        for (const r of data ?? []) count.set(Number(r.debtor_key), (count.get(Number(r.debtor_key)) ?? 0) + 1);
        return [...count].sort((a, b) => b[1] - a[1]).map(([key]) => key);
      };
      const found = await readBrokersByName(names, billedKeys);
      let saved = 0;
      if (found.kept.length) {
        const { error } = await admin.from('broker_factorsoft').upsert(found.kept, { onConflict: 'debtor_key' });
        if (error) return json({ error: `The records could not be saved: ${error.message}` }, 500);
        saved = found.kept.length;
      }
      return json({ saved, missing: found.missing, ambiguous: found.ambiguous, failed: found.failed });
    }
    const mc = normalizeMc(String(body.mc ?? ''));
    if (!mc || mc.length > 8) return json({ error: 'Enter an MC number.' }, 400);

    const all: McCreditSource[] = ['compass', 'trufunding', 'factorsnetwork'];
    // The page asks for one source per call so the quick ones show while the slow one is still being read.
    const wanted = all.filter((s) => !body.source || s === body.source);
    if (!wanted.length) return json({ error: 'Unknown source.' }, 400);
    const kept: KeptBroker[] = [];
    const sources = await Promise.all(wanted.map((s) => runMcCreditSource(s, mc, (row) => kept.push(row))));
    // What TruFunding holds for the broker is kept for the Brokers page. The answer does not wait for it, and a
    // failed save (the table not set up yet) never fails the lookup.
    if (kept.length) {
      try {
        await admin.from('broker_factorsoft').upsert(kept, { onConflict: 'debtor_key' });
      } catch {
        // The lookup stands on its own.
      }
    }
    return json({ mc, queriedAt: new Date().toISOString(), sources });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'MC lookup failed.' }, 500);
  }
});
