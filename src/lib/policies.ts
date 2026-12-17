/**
 * AI policies: the plain-word rules paperwork is checked against (table `review_policies`, migration
 * 20261218100000_review_policies.sql), and the two questions asked of the AI about them (the rate-con-ai function).
 */
import { getSupabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/brokerAi';
import { chosenModel, type AiRole } from '@/lib/aiModel';
import { brokerKey } from '@/lib/rateConRules';

export type PolicyDocument = 'rc' | 'bol' | 'any';
export const DOCUMENT_NAMES: Record<PolicyDocument, string> = { rc: 'Rate con', bol: 'BOL / POD', any: 'Whole packet' };

export interface Policy {
  id: number;
  title: string;
  document: PolicyDocument;
  /** Empty for every carrier. */
  carrier: string;
  rule: string;
  active: boolean;
}
export type PolicyDraft = Omit<Policy, 'id'>;

/** A change the AI proposes; nothing is saved until a person applies it. */
export type PolicyChange = { action: 'add'; policy: PolicyDraft } | { action: 'update'; id: number; policy: PolicyDraft } | { action: 'remove'; id: number };

export interface PolicyResult {
  policy: Policy;
  status: 'pass' | 'fail' | 'unsure';
  detail: string;
  /** Which of the pictures sent it is about, counted from 1. */
  picture: number | null;
  /** Values read off the pages for this rule, as printed, to highlight. */
  found: { label: string; text: string }[];
}

export interface ChatTurn {
  role: 'you' | 'ai';
  text: string;
}

/** The active rules that apply to one carrier. */
export const policiesFor = (all: Policy[], carrier: string) => all.filter((p) => p.active && (!p.carrier.trim() || brokerKey(p.carrier) === brokerKey(carrier)));

/** Whether the rule's own words say a failing invoice is held, not only flagged. */
export const holdsInvoice = (p: Pick<Policy, 'rule'>) => /\bon hold\b|\bhold (the|this|that) (invoice|load)\b/i.test(p.rule) && !/\b(do not|don't|never) (put|hold)\b/i.test(p.rule);

const text = (v: unknown, most: number) => (typeof v === 'string' ? v.trim().slice(0, most) : '');

/** What the AI answered about changes, keeping only the ones that make sense. */
export function readChanges(raw: unknown, existing: Policy[]): PolicyChange[] {
  const out: PolicyChange[] = [];
  for (const c of Array.isArray(raw) ? (raw as Record<string, unknown>[]) : []) {
    const old = existing.find((p) => p.id === Number(c?.id));
    if (c?.action === 'remove') {
      if (old) out.push({ action: 'remove', id: old.id });
      continue;
    }
    if (c?.action !== 'add' && !(c?.action === 'update' && old)) continue;
    const base = c.action === 'update' ? old : undefined;
    const policy: PolicyDraft = {
      title: text(c.title, 120) || base?.title || '',
      document: c.document === 'rc' || c.document === 'bol' || c.document === 'any' ? c.document : (base?.document ?? 'any'),
      carrier: typeof c.carrier === 'string' ? text(c.carrier, 200) : (base?.carrier ?? ''),
      rule: text(c.rule, 12000) || base?.rule || '',
      active: typeof c.active === 'boolean' ? c.active : (base?.active ?? true),
    };
    if (!policy.title || !policy.rule) continue;
    out.push(base ? { action: 'update', id: base.id, policy } : { action: 'add', policy });
  }
  return out;
}

const readFound = (raw: unknown) =>
  (Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [])
    .map((f) => ({ label: text(f?.label, 60), text: text(typeof f?.text === 'number' ? String(f.text) : f?.text, 120) }))
    .filter((f) => f.text)
    .slice(0, 30);

/** One result per rule asked about: a rule the AI did not answer is "unsure", never passed. */
export function readResults(raw: unknown, asked: Policy[]): PolicyResult[] {
  const answers = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  return asked.map((policy) => {
    const a = answers.find((r) => Number(r?.id) === policy.id);
    const status = a?.status === 'pass' || a?.status === 'fail' ? a.status : 'unsure';
    const picture = Number(a?.picture);
    return { policy, status, detail: text(a?.detail, 600) || (a ? '' : 'The AI did not answer this one.'), picture: Number.isInteger(picture) && picture > 0 ? picture : null, found: readFound(a?.found) };
  });
}

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  if (error.code === '42P01' || error.code === 'PGRST205' || /review_policies.*(not exist|schema cache)|schema cache.*review_policies/i.test(error.message)) {
    return new Error('AI policies are not set up yet: run the SQL file 20261218100000_review_policies.sql in Supabase.');
  }
  if (/review_policies_rule_check/.test(error.message)) return new Error('That policy is too long to save until 20261218110000_review_policies_longer.sql is run in Supabase.');
  return new Error(error.message);
}

export async function loadPolicies(): Promise<Policy[]> {
  const { data, error } = await client().from('review_policies').select('id, title, document, carrier, rule, active').order('id');
  if (error) throw explain(error);
  return (data ?? []) as Policy[];
}

export async function applyChange(change: PolicyChange): Promise<void> {
  const table = client().from('review_policies');
  const { error } = change.action === 'add' ? await table.insert(change.policy) : change.action === 'update' ? await table.update(change.policy).eq('id', change.id) : await table.delete().eq('id', change.id);
  if (error) throw explain(error);
}

/** What one question cost, and its answer as it came. */
export interface Spent {
  model: string;
  input: number;
  output: number;
  raw: string;
}

/** `role` null: no model picked in the app is sent, so the server uses its own (the small one for reading). */
async function ask(body: Record<string, unknown>, role: AiRole | null = 'review'): Promise<Spent & { fields: Record<string, unknown> }> {
  const { data, error } = await client().functions.invoke('rate-con-ai', { body: { ...body, ...(role ? chosenModel(role) : {}) } });
  const payload = data as { fields?: Record<string, unknown>; usage?: { model?: string; input?: number; output?: number }; error?: string } | null;
  const failed = payload?.error ?? (error ? ((await errorMessage(error)) ?? 'The AI could not be reached.') : '');
  // The function as deployed before policies does not know these questions.
  if (failed === 'Nothing to read.') throw new Error('The AI function is out of date: deploy rate-con-ai.');
  if (failed) throw new Error(failed);
  const fields = payload?.fields ?? {};
  return { fields, model: payload?.usage?.model ?? '', input: payload?.usage?.input ?? 0, output: payload?.usage?.output ?? 0, raw: JSON.stringify(fields, null, 2) };
}

export async function chatAboutPolicies(turns: ChatTurn[], policies: Policy[]): Promise<{ reply: string; changes: PolicyChange[]; model: string }> {
  const { fields, model } = await ask({ mode: 'policy_chat', turns: turns.slice(-12), policies });
  return { reply: text(fields.reply, 4000) || 'Here is what I would change.', changes: readChanges(fields.changes, policies), model };
}

/** What the AI read on the rate con, correcting what was pulled from its text. */
export interface RateConRead {
  load: string;
  rate: string;
  carrier: string;
  broker: string;
  pickups: string[];
  deliveries: string[];
  /** Payment or handling terms that need attention, such as COD. */
  terms: string[];
}

export function readRateCon(raw: unknown): RateConRead {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => text(x, 200)).filter(Boolean).slice(0, 12) : []);
  const one = (v: unknown) => text(typeof v === 'number' ? String(v) : v, 200);
  return { load: one(r.load), rate: one(r.rate), carrier: one(r.carrier), broker: one(r.broker), pickups: list(r.pickups), deliveries: list(r.deliveries), terms: list(r.terms) };
}

export interface PageStamp {
  kind: 'invoice' | 'rc' | 'bol' | 'other';
  notes: string;
}

/** The cheap first pass: what each picture is, and the clear text on it. `smallOnly`: whatever model is picked in the app. */
export async function stampPages(images: string[], smallOnly = false): Promise<Spent & { stamps: PageStamp[] }> {
  const { fields, ...spent } = await ask({ mode: 'policy_stamp', images }, smallOnly ? null : 'read');
  const raw = Array.isArray(fields.pages) ? (fields.pages as Record<string, unknown>[]) : [];
  return { ...spent, stamps: images.map((_, i) => ({ kind: raw[i]?.kind === 'invoice' || raw[i]?.kind === 'rc' || raw[i]?.kind === 'bol' ? (raw[i].kind as PageStamp['kind']) : 'other', notes: text(raw[i]?.notes, 600) })) };
}

/** One answer per rule from the groups of pages: a failure anywhere stands, else a pass anywhere. */
export function mergeResults(groups: PolicyResult[][]): PolicyResult[] {
  const rank = { fail: 2, pass: 1, unsure: 0 };
  const best = new Map<number, PolicyResult>();
  for (const r of groups.flat()) {
    const held = best.get(r.policy.id);
    // What any group of pages found stays, whichever answer wins.
    const found = [...(held?.found ?? []), ...r.found].filter((f, i, all) => all.findIndex((o) => o.text === f.text) === i);
    best.set(r.policy.id, { ...(!held || rank[r.status] > rank[held.status] ? r : held), found });
  }
  return [...best.values()];
}

/** One group of pages against some rules. `stage` "rc" also returns what the rate con says. */
export async function checkPolicies(stage: 'rc' | 'bol', policies: Policy[], facts: Record<string, unknown>, pictures: { kind: string; image: string }[]): Promise<Spent & { results: PolicyResult[]; rateCon: RateConRead }> {
  const { fields, ...spent } = await ask({ mode: 'policy_check', stage, policies, facts, kinds: pictures.map((p) => p.kind), images: pictures.map((p) => p.image) });
  return { ...spent, results: readResults(fields.results, policies), rateCon: readRateCon(fields.rateCon) };
}
