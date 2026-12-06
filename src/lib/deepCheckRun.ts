/**
 * Runs the deeper look at one suspected wrong broker: asks the AI for every email on the rate con, compares the load
 * number with the broker's paid invoices of the last two months and the domains on their rate cons, and looks for the
 * broker's saved logo. Every step is written down. A step that cannot run says so and never decides alone.
 */
import { getSupabase } from '@/lib/supabase';
import type { ReadPage } from '@/lib/batchReading';
import { findPageDomains } from '@/lib/brokerDomains';
import { isCarriersDomain } from '@/lib/brokerKnowledge';
import type { InvoiceOutcome } from '@/lib/batchMonitor';
import { checkInventory, decide, sequenceFit, withDeepCheck, type AuditStep, type Evidence } from '@/lib/deepCheck';
import { splitInvoices } from '@/lib/history';
import { candidateLoads } from '@/lib/loadNumbers';
import { markInvoicePages } from '@/lib/invoiceLength';
import { matchLogos, type BrokerLogo } from '@/lib/logoMatch';
import { searchPortalInvoices } from '@/lib/portalUpload';
import { valuePages } from '@/lib/rateCon';
import { brokerKey } from '@/lib/rateConRules';
import { drawLogoPages, readInvoiceFiles } from '@/lib/readInvoiceDocs';

export interface DeepContext {
  account: { id: number; label: string };
  row: { invoice_key: number; invoice_no: string; customer: string; amount: number };
  outcome: InvoiceOutcome;
  pages: ReadPage[];
  /** The rate con's text, a string per page. */
  rateConText: string[];
  /** The domains the system holds for this broker. */
  system: string[];
  /** The load number to compare: the portal's, or else the rate con's. */
  loadNo: string;
  logos: BrokerLogo[];
  invoicePages: number;
}

/** Recent means this many days: a broker's load numbers still follow one another over that time. */
const RECENT_DAYS = 62;
/** Paid rate cons read for their domains. */
const READ_PAID = 3;

async function askInventory(pages: string[]): Promise<Record<string, unknown>> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('rate-con-ai', { body: { mode: 'inventory', pages, want: ['broker'] } });
  const payload = data as { fields?: Record<string, unknown>; error?: string } | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) throw new Error('The AI could not be reached');
  return payload?.fields ?? {};
}

const list = (items: string[]) => (items.length ? items.join(', ') : 'none');

export async function deepCheck(ctx: DeepContext): Promise<InvoiceOutcome> {
  const { account, row, outcome, system } = ctx;
  const steps: AuditStep[] = [];
  const evidence: Evidence = { aiFoundSystemDomain: false, aiFoundNone: false, sequence: 'unknown', paidDomains: 'unknown', logo: 'none' };

  steps.push({
    title: '1. Domain on the rate con against the system',
    status: 'fail',
    detail: `The system holds ${(outcome.expected ?? []).length ? list(outcome.expected ?? []) : 'no domain'} for ${row.customer.trim()}; the first reading found ${list(outcome.found ?? [])} on the rate con. ${outcome.message}`.trim(),
  });

  // 2. The AI lists every email on the rate con, to see whether the reader missed one.
  try {
    const fields = await askInventory(ctx.rateConText);
    const domains = checkInventory(fields, ctx.rateConText.join(' '));
    const missed = domains.filter((d) => !(outcome.found ?? []).includes(d));
    evidence.aiFoundSystemDomain = domains.some((d) => system.map((s) => s.toLowerCase()).includes(d));
    // With no domain in the system there is nothing the AI could have failed to find.
    evidence.aiFoundNone = system.length > 0 && !evidence.aiFoundSystemDomain;
    steps.push({
      title: '2. AI reads the rate con again for every email',
      status: evidence.aiFoundSystemDomain ? 'pass' : 'fail',
      detail: `The AI lists ${list(domains)} (words checked against the page). ${missed.length ? `The first reading missed: ${missed.join(', ')}. ` : 'It found nothing the first reading had not. '}${evidence.aiFoundSystemDomain ? 'The system’s domain is among them.' : (system.length ? `None is ${list(system)}.` : 'The system holds no domain to look for.')}`,
    });
  } catch (err) {
    steps.push({ title: '2. AI reads the rate con again for every email', status: 'skipped', detail: `Not done: ${err instanceof Error ? err.message : 'the AI could not be reached'}.` });
  }
  if (evidence.aiFoundSystemDomain) return withDeepCheck(outcome, steps, decide(evidence));

  // 3. The broker's paid invoices of the last two months: the load number's sequence, and the domains their rate cons show.
  try {
    const cutoff = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);
    const { invoices } = await searchPortalInvoices({ accountId: account.id, debtorName: row.customer.trim(), lastYear: true });
    const recent = splitInvoices(invoices, row.customer).paid.filter((i) => !i.invoiceDate || i.invoiceDate >= cutoff);
    const fit = sequenceFit(ctx.loadNo, recent.map((i) => i.poId), candidateLoads(ctx.rateConText));
    evidence.sequence = fit.status;
    steps.push({ title: '3. Load number against the broker’s paid invoices (last 2 months)', status: fit.status === 'fits' ? 'pass' : fit.status === 'unlike' ? 'fail' : 'skipped', detail: fit.detail });

    const seen = new Set<string>();
    let readCount = 0;
    for (const paid of recent.slice(0, READ_PAID)) {
      const { result } = await readInvoiceFiles(account.id, { invoiceKey: paid.invoiceKey, invoiceNo: paid.invoiceNo }, { keepScans: true });
      if (result.kind !== 'doc') continue;
      const rateCon = valuePages(markInvoicePages(result.pages, ctx.invoicePages));
      if (rateCon.length === 0) continue;
      readCount += 1;
      for (const d of findPageDomains(rateCon)) if (!isCarriersDomain(d.domain, row.customer, account.label)) seen.add(d.domain);
    }
    const mine = outcome.found ?? [];
    if (readCount >= 2 && seen.size > 0) {
      const shared = mine.filter((d) => seen.has(d));
      evidence.paidDomains = shared.length > 0 ? 'same' : 'different';
      steps.push({
        title: '4. Layout: the domains on the broker’s paid rate cons',
        status: shared.length > 0 ? 'pass' : 'fail',
        detail: `${readCount} paid rate cons show ${list([...seen])}; this one shows ${list(mine)}${shared.length > 0 ? `, which they share (${list(shared)})` : ', none of which they show'}.`,
      });
    } else {
      steps.push({ title: '4. Layout: the domains on the broker’s paid rate cons', status: 'skipped', detail: readCount < 2 ? `Only ${readCount} paid rate con could be read in the last 2 months.` : 'The paid rate cons showed no domain.' });
    }
  } catch (err) {
    steps.push({ title: '3. Load number against the broker’s paid invoices (last 2 months)', status: 'skipped', detail: `Not done: ${err instanceof Error ? err.message : 'the portal could not be searched'}.` });
  }

  // 5. The broker's saved logo on the rate con.
  const key = brokerKey(row.customer);
  const saved = ctx.logos.filter((l) => l.brokerKey === key);
  if (saved.length === 0) {
    steps.push({ title: '5. Broker’s logo on the rate con', status: 'skipped', detail: 'No logo is saved for this broker (teach one on Check a batch).' });
  } else {
    try {
      const drawn = await drawLogoPages(account.id, { invoiceKey: row.invoice_key, invoiceNo: row.invoice_no }, ctx.pages);
      const searched = drawn.filter((l) => !ctx.pages.some((p) => p.invoice && p.file === l.file && p.page === l.page)).slice(0, 4);
      const found = searched.length ? await matchLogos(searched, saved, { key, namedInText: false }) : [];
      const mine = found.find((f) => f.brokerKey === key);
      evidence.logo = mine ? 'found' : 'absent';
      steps.push({
        title: '5. Broker’s logo on the rate con',
        status: mine ? 'pass' : 'fail',
        detail: mine ? `The saved logo of ${row.customer.trim()} is on the rate con.` : `The saved logo of ${row.customer.trim()} was not found on ${searched.length} rate con page${searched.length === 1 ? '' : 's'}${found.length ? `; the logo of ${found[0].brokerKey} was` : ''}.`,
      });
    } catch {
      steps.push({ title: '5. Broker’s logo on the rate con', status: 'skipped', detail: 'The pages could not be drawn.' });
    }
  }

  return withDeepCheck(outcome, steps, decide(evidence));
}

// ---- a broker with no domain in the system ----

export interface PaidDomains {
  /** Paid rate cons of the last two months that could be read. */
  read: number;
  /** How many of them show each domain. */
  count: Map<string, number>;
}

/** Remembers each broker's paid-rate-con domains for a run, so a broker with many invoices is looked up once. */
export type PaidCache = Map<string, Promise<PaidDomains>>;

async function paidDomainsOf(ctx: Pick<DeepContext, 'account' | 'row' | 'invoicePages'>): Promise<PaidDomains> {
  const { account, row } = ctx;
  const cutoff = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);
  const { invoices } = await searchPortalInvoices({ accountId: account.id, debtorName: row.customer.trim(), lastYear: true });
  const recent = splitInvoices(invoices, row.customer).paid.filter((i) => !i.invoiceDate || i.invoiceDate >= cutoff);
  const out: PaidDomains = { read: 0, count: new Map() };
  for (const paid of recent.slice(0, READ_PAID)) {
    const { result } = await readInvoiceFiles(account.id, { invoiceKey: paid.invoiceKey, invoiceNo: paid.invoiceNo }, { keepScans: true });
    if (result.kind !== 'doc') continue;
    const rateCon = valuePages(markInvoicePages(result.pages, ctx.invoicePages));
    if (rateCon.length === 0) continue;
    out.read += 1;
    for (const d of new Set(findPageDomains(rateCon).filter((f) => !isCarriersDomain(f.domain, row.customer, account.label)).map((f) => f.domain))) {
      out.count.set(d, (out.count.get(d) ?? 0) + 1);
    }
  }
  return out;
}

const squashed = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * A broker the system holds no domain for: what its paid rate cons of the last two months usually show. A domain on most
 * of them and on this one too, that carries a word of the broker's name, is offered for approval.
 */
export async function setupLook(ctx: Pick<DeepContext, 'account' | 'row' | 'outcome' | 'invoicePages'>, cache: PaidCache): Promise<InvoiceOutcome> {
  const { outcome, row } = ctx;
  const key = `${ctx.account.id}:${brokerKey(row.customer)}`;
  const steps: AuditStep[] = [
    { title: '1. Domain on the rate con against the system', status: 'skipped', detail: `The system holds no approved domain for ${row.customer.trim()}. The rate con shows: ${list(outcome.found ?? [])}.` },
  ];
  let paid: PaidDomains;
  try {
    if (!cache.has(key)) cache.set(key, paidDomainsOf(ctx));
    paid = await cache.get(key)!;
  } catch (err) {
    cache.delete(key);
    steps.push({ title: '2. Domains on the broker’s paid rate cons (last 2 months)', status: 'skipped', detail: `Not done: ${err instanceof Error ? err.message : 'the portal could not be searched'}.` });
    return { ...outcome, audit: steps };
  }
  if (paid.read === 0) {
    steps.push({ title: '2. Domains on the broker’s paid rate cons (last 2 months)', status: 'skipped', detail: 'No paid rate con from the last 2 months could be read.' });
    return { ...outcome, audit: steps };
  }
  const usual = [...paid.count].sort((a, b) => b[1] - a[1]);
  steps.push({
    title: '2. Domains on the broker’s paid rate cons (last 2 months)',
    status: 'info',
    detail: `${paid.read} paid rate con${paid.read === 1 ? '' : 's'} read: ${usual.map(([d, n]) => `${d} on ${n}`).join(', ') || 'no domain'}.`,
  });
  const words = row.customer.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !['inc', 'llc', 'the', 'dba', 'corp', 'ltd', 'logistics', 'freight', 'transport', 'transportation', 'trucking', 'group', 'services'].includes(w));
  const here = new Set(outcome.found ?? []);
  const candidates = usual.filter(([d, n]) => n >= 2 && n * 2 >= paid.read && here.has(d) && words.some((w) => squashed(d).includes(w)));
  if (candidates.length === 1) {
    const [domain, n] = candidates[0];
    steps.push({ title: '3. Suggested domain', status: 'pass', detail: `${domain} is on ${n} of ${paid.read} paid rate cons of ${row.customer.trim()}, is on this one, and carries the broker’s name. Approve it to settle this broker.` });
    return { ...outcome, level: 'warning', kind: 'new_domain', label: 'New domain?', found: [domain], aiNote: `${domain} is on ${n} of ${paid.read} paid rate cons`, message: `${domain} is on ${n} of ${paid.read} recent paid rate cons of ${row.customer.trim()}: approve it as the broker's domain.`, audit: steps };
  }
  steps.push({ title: '3. Suggested domain', status: 'skipped', detail: candidates.length > 1 ? `Several domains qualify (${candidates.map((c) => c[0]).join(', ')}): a person picks.` : 'No domain is both usual on the paid rate cons and on this one with the broker’s name in it.' });
  return { ...outcome, audit: steps };
}
