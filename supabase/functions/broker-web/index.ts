/**
 * Broker website lookups. Two kinds of caller, both JSON { action, ... }:
 *  - Signed-in people: 'logins' | 'login_save' | 'login_delete' | 'lookup_request' | 'lookups'. Everything is scoped to their team.
 *    Passwords are encrypted here (PORTAL_CRED_KEY) and never sent back.
 *  - The worker program, with the header x-worker-token (secret BROKER_WORKER_TOKEN): 'worker_claim' | 'worker_finish'.
 *    It gets the login of the job it claimed and nothing else.
 * Tables: broker_web_logins, broker_web_lookups (migration 20261218170000_broker_web_lookup.sql), reached only from here.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { decryptPassword, resolveCaller } from '../_shared/portalAccess.ts';
import { validLoadUrl, validLoginUrl } from '../../../src/lib/brokerWeb.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-worker-token',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const BUCKET = 'broker-web-shots';
/** A lookup newer than this is shown again instead of asking the website again. */
const FRESH_MS = 6 * 60 * 60_000;
/** A job still "running" after this long was lost with its worker and is queued again. */
const STALE_MS = 10 * 60_000;

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

async function encrypt(plain: string): Promise<string> {
  const secret = Deno.env.get('PORTAL_CRED_KEY');
  if (!secret || secret.length < 16) throw new Error('PORTAL_CRED_KEY is not set. Add it as a Supabase function secret (16+ characters).');
  const key = await crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain)));
  return `${toB64(iv)}.${toB64(cipher)}`;
}

const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? '');

    // --- the worker ---
    if (action === 'worker_claim' || action === 'worker_finish' || action === 'worker_progress') {
      const token = Deno.env.get('BROKER_WORKER_TOKEN');
      if (!token || token.length < 16 || req.headers.get('x-worker-token') !== token) return json({ error: 'Not allowed' }, 401);
      if (action === 'worker_claim') {
        await admin.from('broker_web_lookups').update({ status: 'queued' }).eq('status', 'running').lt('started_at', new Date(Date.now() - STALE_MS).toISOString());
        const { data: next } = await admin.from('broker_web_lookups').select('id').eq('status', 'queued').order('created_at').limit(1).maybeSingle();
        if (!next) return json({ job: null });
        // Taken only if it is still queued, so two workers never share a job.
        const { data: taken } = await admin.from('broker_web_lookups').update({ status: 'running', started_at: new Date().toISOString() }).eq('id', next.id).eq('status', 'queued').select('id, owner_id, broker_key, broker_name, load_number, invoice_no, billed').maybeSingle();
        if (!taken) return json({ job: null });
        const { data: login } = await admin.from('broker_web_logins').select('url, load_url, username, password_enc').eq('owner_id', taken.owner_id).eq('broker_key', taken.broker_key).maybeSingle();
        if (!login) {
          await admin.from('broker_web_lookups').update({ status: 'failed', finished_at: new Date().toISOString(), result: { outcome: 'error', rate: null, rateText: '', loadStatus: '', issues: [], notes: 'No website login is saved for this broker.' } }).eq('id', taken.id);
          return json({ job: null });
        }
        return json({ job: { id: taken.id, brokerName: taken.broker_name, loadNumber: taken.load_number, invoiceNo: taken.invoice_no, billed: taken.billed == null ? null : Number(taken.billed), url: login.url, loadUrl: login.load_url ?? '', username: login.username, password: await decryptPassword(login.password_enc) } });
      }
      const id = Number(body.id);
      if (action === 'worker_progress') {
        const { data: row } = await admin.from('broker_web_lookups').select('steps').eq('id', id).eq('status', 'running').maybeSingle();
        if (!row) return json({ ok: false });
        const steps = [...((row.steps as unknown[]) ?? []), { at: new Date().toISOString(), text: text(body.text, 200) }].slice(-40);
        await admin.from('broker_web_lookups').update({ steps }).eq('id', id);
        return json({ ok: true });
      }
      const { data: job } = await admin.from('broker_web_lookups').select('id, owner_id').eq('id', id).eq('status', 'running').maybeSingle();
      if (!job) return json({ error: 'No such running job' }, 404);
      let path: string | null = null;
      const shot = text(body.screenshot, 6_000_000);
      if (shot) {
        path = `${job.owner_id}/${id}.jpg`;
        const bytes = Uint8Array.from(atob(shot), (c) => c.charCodeAt(0));
        const up = await admin.storage.from(BUCKET).upload(path, bytes, { contentType: 'image/jpeg', upsert: true });
        if (up.error) path = null;
      }
      const failed = body.status === 'failed';
      await admin.from('broker_web_lookups').update({ status: failed ? 'failed' : 'done', result: body.result ?? null, screenshot_path: path, finished_at: new Date().toISOString() }).eq('id', id);
      return json({ ok: true });
    }

    // --- people ---
    const caller = await resolveCaller(req, admin);
    if (!caller) return json({ error: 'Sign in again' }, 401);
    const owner = caller.ownerId;

    if (action === 'logins') {
      const { data, error } = await admin.from('broker_web_logins').select('broker_key, broker_name, url, load_url, username').eq('owner_id', owner);
      if (error) throw new Error(error.message);
      return json({ logins: (data ?? []).map((l) => ({ brokerKey: l.broker_key, brokerName: l.broker_name, url: l.url, loadUrl: l.load_url ?? '', username: l.username })) });
    }

    if (action === 'login_save') {
      const brokerKey = text(body.brokerKey, 200);
      const url = validLoginUrl(text(body.url, 300));
      const username = text(body.username, 200);
      const password = String(body.password ?? '');
      if (!brokerKey) return json({ error: 'Which broker?' }, 400);
      if (!url) return json({ error: 'The website address must start with https://' }, 400);
      if (!username) return json({ error: 'Enter the login email or username.' }, 400);
      const loadUrl = validLoadUrl(text(body.loadUrl, 300), url);
      if (loadUrl === undefined) return json({ error: 'The load page address must be https, on the same website, and contain {load} where the load number goes.' }, 400);
      const { data: held } = await admin.from('broker_web_logins').select('password_enc').eq('owner_id', owner).eq('broker_key', brokerKey).maybeSingle();
      if (!held && !password) return json({ error: 'Enter the password.' }, 400);
      const { error } = await admin.from('broker_web_logins').upsert({ owner_id: owner, broker_key: brokerKey, broker_name: text(body.brokerName, 200), url, load_url: loadUrl, username, password_enc: password ? await encrypt(password) : held!.password_enc, updated_by: caller.email, updated_at: new Date().toISOString() });
      if (error) throw new Error(error.message);
      return json({ ok: true });
    }

    if (action === 'login_delete') {
      const { error } = await admin.from('broker_web_logins').delete().eq('owner_id', owner).eq('broker_key', text(body.brokerKey, 200));
      if (error) throw new Error(error.message);
      return json({ ok: true });
    }

    if (action === 'lookup_request') {
      const brokerKey = text(body.brokerKey, 200);
      const loadNumber = text(body.loadNumber, 100);
      if (!brokerKey || !loadNumber) return json({ error: 'A broker and a load number are needed.' }, 400);
      const { data: login } = await admin.from('broker_web_logins').select('broker_key').eq('owner_id', owner).eq('broker_key', brokerKey).maybeSingle();
      if (!login) return json({ error: 'No website login is saved for this broker.' }, 400);
      if (body.again !== true) {
        const { data: recent } = await admin.from('broker_web_lookups').select('id, status, created_at').eq('owner_id', owner).eq('broker_key', brokerKey).eq('load_number', loadNumber).neq('status', 'failed').order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (recent && (recent.status !== 'done' || Date.now() - new Date(recent.created_at as string).getTime() < FRESH_MS)) return json({ id: recent.id, queued: false });
      }
      const billed = Number(body.billed);
      const { data, error } = await admin.from('broker_web_lookups').insert({ owner_id: owner, broker_key: brokerKey, broker_name: text(body.brokerName, 200), load_number: loadNumber, invoice_no: text(body.invoiceNo, 60), billed: Number.isFinite(billed) ? billed : null, requested_by: caller.email }).select('id').single();
      if (error) throw new Error(error.message);
      return json({ id: data.id, queued: true });
    }

    if (action === 'lookups') {
      const items = (Array.isArray(body.items) ? body.items : []).slice(0, 300) as { brokerKey: string; loadNumber: string }[];
      const keys = [...new Set(items.map((i) => text(i.brokerKey, 200)))];
      const loads = [...new Set(items.map((i) => text(i.loadNumber, 100)))];
      if (!keys.length) return json({ lookups: [] });
      const { data, error } = await admin.from('broker_web_lookups').select('id, broker_key, load_number, invoice_no, billed, status, result, screenshot_path, created_at, steps, started_at').eq('owner_id', owner).in('broker_key', keys).in('load_number', loads).order('created_at', { ascending: false }).limit(1000);
      if (error) throw new Error(error.message);
      const newest = new Map<string, NonNullable<typeof data>[number]>();
      for (const row of data ?? []) if (!newest.has(`${row.broker_key}|${row.load_number}`)) newest.set(`${row.broker_key}|${row.load_number}`, row);
      const lookups = await Promise.all([...newest.values()].map(async (r) => {
        const signed = r.screenshot_path ? await admin.storage.from(BUCKET).createSignedUrl(r.screenshot_path as string, 3600) : null;
        return { id: r.id, brokerKey: r.broker_key, loadNumber: r.load_number, invoiceNo: r.invoice_no, billed: r.billed == null ? null : Number(r.billed), status: r.status, result: r.result, screenshot: signed?.data?.signedUrl ?? null, createdAt: r.created_at, steps: r.steps ?? [], startedAt: r.started_at ?? null };
      }));
      return json({ lookups });
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Something went wrong' }, 500);
  }
});
