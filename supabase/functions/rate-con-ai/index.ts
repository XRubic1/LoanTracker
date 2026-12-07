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
import { ask } from '../_shared/ai.ts';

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

const VERIFY = `You check a trucking rate confirmation (rate con) against what was billed. Return JSON only.
For each field, say whether the billed value is on this rate con in the right role, and copy the exact words that show it ("quote": character for character, one line).
- broker: the broker (the company that hires the carrier) is the billed broker, a spelling variant of it, or a company clearly the same.
- carrier: the carrier that hauls the load is the billed carrier or clearly the same company.
- load: the billed number is the load / order / reference number of this load (formatting such as a prefix, dashes or spaces may differ).
- amount: the billed dollar amount is the total agreed rate paid to the carrier.
Answer as {"broker":{"present":true|false,"quote":"..."},...} for only the requested fields. If you cannot find it, present is false. Never guess.`;

const DOMAINS = `You help check a trucking rate confirmation (rate con). The text may come from text recognition on a scan, so letters can be misread (o/a, i/j/l, m/rn). Return JSON only.
You are given a broker and the email domains the system holds for it. List every email address on the rate con that belongs to the broker's own staff (not the carrier, not a bank, factoring or payment company).
For each, "quote" is the email address copied character for character from the text, and "intended" is the one domain from the system's list that it was meant to be, or "" if it is none of them. Never invent an address.
Answer as {"emails":[{"quote":"...","intended":"..."}]}.`;

const IDENTIFY = `You read a trucking rate confirmation (rate con). The text may come from text recognition on a scan, so letters can be misread. Return JSON only.
Find the BROKER: the company that hires the carrier to haul the load and pays for it. It is not the carrier, not the shipper or consignee, and not a factoring, bank or payment company.
Give its name as written on the document and the exact words you took it from ("quote": copy character for character, one line).
Also list every email address of the broker's own staff (dispatch, operations, carrier support, accounting), each with the exact words it was taken from.
Answer as {"broker":{"name":"...","quote":"..."},"emails":[{"email":"...","quote":"..."}]}. If the broker is not on the document, leave "broker" out. Never guess or invent.`;

const INVENTORY = `You read a trucking rate confirmation (rate con). The text may come from text recognition on a scan, so letters can be misread. Return JSON only.
List EVERY email address written anywhere on the document, each with the exact words you took it from ("quote": character for character, one line). Do not skip any, and do not invent any.
Answer as {"emails":[{"email":"...","quote":"..."}]}.`;

const BOL = `You read the pages of a trucking invoice packet that are attached as pictures. Some are bills of lading (BOL), delivery receipts or proof-of-delivery papers; others may be something else (a rate confirmation, a lumper receipt, a scale ticket). They may be scans, crooked, faint or handwritten: read them carefully, including handwriting and stamps. Return JSON only.
For EACH picture, in the order given, say what it is and read it. Never guess: when a value is not on the page, or you cannot read it, use null. Do not copy values from the rate confirmation text into the BOL.
Fields of a BOL, as written on the BOL itself:
- shipper: where the freight was picked up (the "ship from" / shipper box): {"name":"...","city":"...","state":"TX"} (two-letter state).
- consignee: where it was delivered (the "ship to" / consignee box), same shape.
- shipDate and deliveryDate: dates as YYYY-MM-DD. shipDate is the pickup / ship / date shipped; deliveryDate is the date received or delivered, usually beside the receiver's signature or stamp.
- references: every number that identifies the load or the order on the page (BOL number, PO, order, load, pro, shipment, pickup and delivery numbers), as strings. Never include the seal number, phone numbers, dollar amounts or MC / DOT numbers.
- weight: total weight in pounds as a number. pieces: total pieces / pallets / cartons as a number. commodity: a few words for the goods.
- shipperSigned and receiverSigned: true when there is a signature, stamp or initials in that place, false when that place is blank, null when the page does not have it.
- legible: false when the page is too poor to read the places or dates.
Answer as {"pictures":[{"isBol":true|false,"kind":"bol|pod|rate_con|other","shipper":{...},"consignee":{...},"shipDate":null,"deliveryDate":null,"references":[],"weight":null,"pieces":null,"commodity":null,"shipperSigned":null,"receiverSigned":null,"legible":true}]}.
Give one entry in "pictures" for every picture, even one that is not a BOL (then only isBol and kind).`;

const RC_FACTS = `You read a trucking rate confirmation (rate con) and double-check what a program already read from it. The text may come from text recognition on a scan, so letters can be misread. Return JSON only.
You are given "Already read": what the program found (it may be wrong or incomplete). Read the rate con yourself. For every item give what the document says and the exact words you took it from ("quote": copy it character for character from the text, one line). Correct the program where the document says otherwise, and fill in what it missed. If an item is not on the document leave it out: never guess.
Items:
- pickups: every place freight is picked up (shipper / origin / pickup stop), each {"place":"City, ST","date":"YYYY-MM-DD" or null,"quote":"..."}. The date is the pickup appointment date.
- deliveries: every place freight is delivered (consignee / destination / delivery stop), same shape. Date is the delivery appointment date.
- load: the broker's load / order / reference number, {"value":"...","quote":"..."}.
- references: other numbers written beside the stops (PO, pickup #, delivery #, BOL #), [{"value":"...","quote":"..."}].
- weight: total weight in pounds as a number, {"value":42000,"quote":"..."}. pieces: total pieces / pallets / cartons, same shape. commodity: the goods in a few words, {"value":"...","quote":"..."}.
Never use the broker's, the carrier's or a billing address as a stop. Pickups and deliveries are different places.
Answer as {"pickups":[...],"deliveries":[...],"load":{...},"references":[...],"weight":{...},"pieces":{...},"commodity":{...}}.`;

const BOL_MODES = ['bol', 'rc_facts'];

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const caller = await resolveCaller(req, admin);
    if (!caller) return json({ error: 'Sign in to use the AI fill-in.' }, 401);
    const body = (await req.json().catch(() => ({}))) as { pages?: unknown; want?: unknown; mode?: unknown; billed?: Record<string, unknown> };
    const pages = Array.isArray(body.pages) ? body.pages.map((p) => String(p)) : [];
    const verifying = body.mode === 'verify';
    const domains = body.mode === 'domain';
    const identify = body.mode === 'identify';
    const inventory = body.mode === 'inventory';
    const bol = body.mode === 'bol';
    const allowed: readonly string[] = bol || body.mode === 'rc_facts' ? ['bol'] : domains || identify || inventory ? ['broker'] : verifying ? ['broker', 'carrier', 'load', 'amount'] : FIELDS;
    const want = (Array.isArray(body.want) ? body.want.map(String) : []).filter((f) => allowed.includes(f));
    const images = (Array.isArray((body as { images?: unknown }).images) ? ((body as { images: unknown[] }).images) : [])
      .filter((i): i is string => typeof i === 'string' && i.length > 100 && i.length < (bol ? 3_000_000 : 1_500_000))
      .slice(0, bol ? 4 : 3);
    if (BOL_MODES.includes(String(body.mode))) {
      let answer;
      if (bol) {
        if (images.length === 0) return json({ error: 'No page pictures to read.' }, 400);
        answer = await ask(BOL, `${images.length} picture${images.length === 1 ? '' : 's'} attached, in order.`, 3000, images, true);
      } else {
        if (pages.length === 0) return json({ error: 'Nothing to read.' }, 400);
        const rcText = pages.map((p, i) => `--- rate confirmation page ${i + 1} ---\n${p}`).join('\n').slice(0, MAX_CHARS);
        answer = await ask(RC_FACTS, `Already read: ${JSON.stringify(body.billed ?? {}).slice(0, 3000)}\n\n${rcText}`, 2000, [], true);
      }
      const raw = answer.text;
      try {
        const fields = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
        return json({ fields, usage: { model: answer.model, input: answer.input, output: answer.output } });
      } catch {
        return json({ error: 'The AI answer could not be read.' }, 502);
      }
    }
    if ((pages.length === 0 && !(identify && images.length > 0)) || want.length === 0) return json({ error: 'Nothing to read.' }, 400);
    const text = pages.map((p, i) => `--- page ${i + 1} ---\n${p}`).join('\n').slice(0, MAX_CHARS);
    const carrier = identify && typeof body.billed?.carrier === 'string' && body.billed.carrier ? `The carrier is ${body.billed.carrier}: it is never the broker.
` : '';
    const billed = identify ? carrier : verifying || domains ? `Billed: ${JSON.stringify(body.billed ?? {})}\n` : '';
    const answer = await ask(inventory ? INVENTORY : identify ? IDENTIFY : domains ? DOMAINS : verifying ? VERIFY : PROMPT, `${billed}Requested fields: ${want.join(', ')}\n\n${images.length ? 'The pages of the rate confirmation are attached as pictures.\n' : ''}${text}`, inventory ? 1400 : 700, images);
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
