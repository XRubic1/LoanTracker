/** Broker website lookups, the pure part: what a lookup returns, how it is judged against the billed rate, and the rules the worker keeps. */

export type WebOutcome = 'found' | 'not_found' | 'needs_person' | 'error';

export interface WebResult {
  outcome: WebOutcome;
  /** The rate the site shows for the load, in dollars. */
  rate: number | null;
  /** The rate as printed. */
  rateText: string;
  /** What the site says about the load ("Delivered", "Paid", "On hold"...). */
  loadStatus: string;
  /** Anything about the load that needs a look (a dispute, a deduction, a different carrier...). */
  issues: string[];
  /** One sentence in plain English. */
  notes: string;
}

export interface WebLookup {
  id: number;
  brokerKey: string;
  loadNumber: string;
  invoiceNo: string;
  billed: number | null;
  status: 'queued' | 'running' | 'done' | 'failed';
  result: WebResult | null;
  /** What the worker did, step by step, in plain English. */
  steps: { at: string; text: string }[];
  startedAt: string | null;
  /** A short-lived link to the screenshot. */
  screenshot: string | null;
  createdAt: string;
}

export interface WebLogin {
  brokerKey: string;
  brokerName: string;
  url: string;
  username: string;
  /** The address of one load's page, with {load} where its number goes (optional). */
  loadUrl: string;
}

export type WebVerdict = { tone: 'ok' | 'bad' | 'warn' | 'wait'; text: string };

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** One line for an invoice: what the site said about the load, next to what was billed. */
export function judgeWeb(lookup: WebLookup | undefined, billed: number): WebVerdict | null {
  if (!lookup) return null;
  if (lookup.status === 'queued') return { tone: 'wait', text: 'Waiting for the worker to pick it up' };
  if (lookup.status === 'running') return { tone: 'wait', text: lookup.steps.length ? lookup.steps[lookup.steps.length - 1].text : 'The worker started: opening the website…' };
  const r = lookup.result;
  if (lookup.status === 'failed' || !r || r.outcome === 'error') return { tone: 'warn', text: r?.notes || 'The website lookup failed' };
  if (r.outcome === 'needs_person') return { tone: 'warn', text: r.notes || 'The website needs a person (a code or a CAPTCHA)' };
  if (r.outcome === 'not_found' || r.rate == null) return { tone: 'warn', text: r.notes || 'The load was not found on the website' };
  if (Math.abs(r.rate - billed) >= 0.005) return { tone: 'bad', text: `Website rate ${usd(r.rate)}, billed ${usd(billed)}` };
  if (r.issues.length) return { tone: 'warn', text: `Website rate ${usd(r.rate)} matches. ${r.issues[0]}` };
  return { tone: 'ok', text: `Website rate ${usd(r.rate)} matches${r.loadStatus ? ` · ${r.loadStatus}` : ''}` };
}

/** Whether a stored login's address is one the worker may open: https, with a real host. */
export function validLoginUrl(text: string): string | null {
  try {
    const u = new URL(text.trim());
    if (u.protocol !== 'https:' || !u.hostname.includes('.') || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** A load page address: https, on the same site as the login page, with {load} in it. Empty is fine (the AI finds the load itself). */
export function validLoadUrl(template: string, loginUrl: string): string | null | undefined {
  const text = template.trim();
  if (!text) return null;
  if (!text.includes('{load}')) return undefined;
  const probe = validLoginUrl(text.replace('{load}', 'X'));
  return probe && sameSite(probe, loginUrl) ? text : undefined;
}

/** The address of one load's page. */
export const loadPageUrl = (template: string, load: string): string => template.replace('{load}', encodeURIComponent(load.trim()));

/** The part of a host the worker stays inside: "app.traffix.com" and "login.traffix.com" are both "traffix.com". */
export function siteOf(host: string): string {
  const parts = host.toLowerCase().split('.');
  const twoPartTld = /^(co|com|org|net)$/.test(parts[parts.length - 2] ?? '') && (parts[parts.length - 1] ?? '').length === 2;
  return parts.slice(twoPartTld ? -3 : -2).join('.');
}

/** Whether an address is on the same site as the login page. */
export function sameSite(url: string, loginUrl: string): boolean {
  try {
    return siteOf(new URL(url).hostname) === siteOf(new URL(loginUrl).hostname);
  } catch {
    return false;
  }
}

/** Things the worker never clicks: it reads, it does not pay, accept, send or change anything. */
const FORBIDDEN = /\b(pay|quick\s*pay|accept|approve|submit|send|delete|remove|cancel|dispute|confirm|book|bid|reject|decline|sign\s*out|log\s*out|logout|save|update|upload|post)\b/i;
/** Logging in and searching are the only actions that look like these words but are needed. */
const ALLOWED = /\b(log\s*in|login|sign\s*in|search|find|go|continue|next|track|filter|apply)\b/i;

/** Whether the worker may click an element, judged from its visible text and label. */
export function mayClick(label: string): boolean {
  const text = label.trim();
  if (ALLOWED.test(text) && !/\b(pay|accept|approve|delete|dispute)\b/i.test(text)) return true;
  return !FORBIDDEN.test(text);
}
