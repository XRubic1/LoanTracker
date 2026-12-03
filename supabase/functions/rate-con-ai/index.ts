/**
 * Rate con AI fill-in. Given the text of a rate confirmation's pages and the fields the reader could not find,
 * asks a language model for them. Every answer comes with the exact words it was taken from; the app accepts an
 * answer only when those words really are on the pages.
 *
 * Secrets (supabase secrets set): AI_API_KEY, AI_PROVIDER ('openai' or 'anthropic', default openai), AI_MODEL (optional).
 * Signed-in people only. Body: { pages: string[], want: string[], billed?: { broker, carrier, load, amount } }.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { resolveCaller } from '../_shared/portalAccess.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const FIELDS = ['pickup', 'delivery', 'carrier', 'load', 'amount'] as const;
/** Most text sent for one invoice, so one call stays cheap. */
const MAX_CHARS = 14000;

const PROMPT = `You read a trucking rate confirmation (rate con). Return JSON only.
For each requested field give what the document says and the exact words you took it from ("quote": copy it character for character from the text, no more than one line).
Fields:
- pickup: every place freight is picked up (shipper/origin), as {"place": "City, ST", "quote": "..."}.
- delivery: every place freight is delivered (consignee/destination), same shape.
- carrier: the trucking company that hauls the load (not the broker), {"value": "...", "quote": "..."}.
- load: the broker's load / order / reference number for this load, {"value": "...", "quote": "..."}.
- amount: the total agreed rate paid to the carrier in dollars, {"value": 1234.5, "quote": "..."}.
Rules: pickups and deliveries are different places; never use the broker's, the carrier's or a billing address. If a field is not on the document, leave it out. Never guess.
Answer as {"pickup":[...],"delivery":[...],"carrier":{...},"load":{...},"amount":{...}} with only the requested fields.`;

interface Answer {
  text: string;
  model: string;
  input: number;
  output: number;
}

const VERIFY = `You check a trucking rate confirmation (rate con) against what was billed. Return JSON only.
For each field, say whether the billed value is on this rate con in the right role, and copy the exact words that show it ("quote": character for character, one line).
- broker: the broker (the company that hires the carrier) is the billed broker, a spelling variant of it, or a company clearly the same.
- carrier: the carrier that hauls the load is the billed carrier or clearly the same company.
- load: the billed number is the load / order / reference number of this load (formatting such as a prefix, dashes or spaces may differ).
- amount: the billed dollar amount is the total agreed rate paid to the carrier.
Answer as {"broker":{"present":true|false,"quote":"..."},...} for only the requested fields. If you cannot find it, present is false. Never guess.`;

async function ask(system: string, user: string): Promise<Answer> {
  const key = Deno.env.get('AI_API_KEY');
  if (!key) throw new Error('The AI key is not set up (supabase secrets set AI_API_KEY).');
  const provider = (Deno.env.get('AI_PROVIDER') ?? 'openai').toLowerCase();
  if (provider === 'anthropic') {
    const model = Deno.env.get('AI_MODEL') ?? 'claude-haiku-5-5';
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        max_tokens: 700,
        system,
        messages: [{ role: 'user', content: user }],
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message ?? 'The AI service refused the request.');
    return { text: String(data?.content?.[0]?.text ?? ''), model, input: Number(data?.usage?.input_tokens ?? 0), output: Number(data?.usage?.output_tokens ?? 0) };
  }
  const model = Deno.env.get('AI_MODEL') ?? 'gpt-4o-mini';
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      max_tokens: 700,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message ?? 'The AI service refused the request.');
  return { text: String(data?.choices?.[0]?.message?.content ?? ''), model, input: Number(data?.usage?.prompt_tokens ?? 0), output: Number(data?.usage?.completion_tokens ?? 0) };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const caller = await resolveCaller(req, admin);
    if (!caller) return json({ error: 'Sign in to use the AI fill-in.' }, 401);
    const body = (await req.json().catch(() => ({}))) as { pages?: unknown; want?: unknown; mode?: unknown; billed?: Record<string, unknown> };
    const pages = Array.isArray(body.pages) ? body.pages.map((p) => String(p)) : [];
    const verifying = body.mode === 'verify';
    const allowed: readonly string[] = verifying ? ['broker', 'carrier', 'load', 'amount'] : FIELDS;
    const want = (Array.isArray(body.want) ? body.want.map(String) : []).filter((f) => allowed.includes(f));
    if (pages.length === 0 || want.length === 0) return json({ error: 'Nothing to read.' }, 400);
    const text = pages.map((p, i) => `--- page ${i + 1} ---\n${p}`).join('\n').slice(0, MAX_CHARS);
    const billed = verifying ? `Billed: ${JSON.stringify(body.billed ?? {})}\n` : '';
    const answer = await ask(verifying ? VERIFY : PROMPT, `${billed}Requested fields: ${want.join(', ')}\n\n${text}`);
    const raw = answer.text;
    let fields: unknown = {};
    try {
      fields = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
    } catch {
      return json({ error: 'The AI answer could not be read.' }, 502);
    }
    return json({ fields, usage: { model: answer.model, input: answer.input, output: answer.output } });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Something went wrong.' }, 500);
  }
});
