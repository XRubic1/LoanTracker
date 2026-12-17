import { chosenModel } from '@/lib/aiModel';
/**
 * Runs the deeper look at one suspected wrong broker: asks the AI for every email on the rate con, compares the load
 * number with the broker's recent paid invoices and the domains on their rate cons, and looks for the broker's saved
 * logo. The paid invoices come from this client, and from other clients that billed the same broker when this one has
 * too few. Every step is written down. A step that cannot run says so and never decides alone.
 */
import { getSupabase } from '@/lib/supabase';
import type { ReadPage } from '@/lib/batchReading';
import { findPageDomains } from '@/lib/brokerDomains';
import { isCarriersDomain } from '@/lib/brokerKnowledge';
import type { InvoiceOutcome } from '@/lib/batchMonitor';
import { checkInventory, decide, FEWEST_PAID, matchSummary, relationship, sequenceFit, similarBrokers, withDeepCheck, type AuditStep, type Evidence } from '@/lib/deepCheck';
import { wrongRecord } from '@/lib/batchMonitorDb';
import type { BrokerFact } from '@/lib/brokerKnowledge';
import { splitInvoices } from '@/lib/history';
import { candidateLoads } from '@/lib/loadNumbers';
import { markInvoicePages } from '@/lib/invoiceLength';
import { matchLogos, type BrokerLogo } from '@/lib/logoMatch';
import { brokerLedger } from '@/lib/brokerLedgerDb';
import { searchPortalInvoices, type PortalInvoice } from '@/lib/portalUpload';
import { companyMentioned, sameCompany, valuePages } from '@/lib/rateCon';
import { brokerKey } from '@/lib/rateConRules';
import { drawLogoPages, readInvoiceFiles } from '@/lib/readInvoiceDocs';

/** Recent means this many days: a broker's load numbers still follow one another over that time. */
const RECENT_DAYS = 62;
/** How far back paid invoices are taken when the last two months gave too few. */
const WIDER_DAYS = 183;
/** Paid rate cons read for their domains. */
const READ_PAID = 3;

/** A paid invoice of the broker, and which client billed it. */
interface PaidItem {
  accountId: number;
  label: string;
  invoice: PortalInvoice;
}

export interface PaidHistory {
  /** This client's own recent paid invoices, from the portal. */
  items: PaidItem[];
  /** The load numbers to follow: this client's, and when it has too few, those learned from other clients. */
  loads: string[];
  /** How far back this client's invoices reach, in days. */
  days: number;
  /** Where the history came from, in words. */
  from: string;
  /** Every other client's learned paid invoices of this broker, with the domains on their rate cons. */
  ledger: { domains: PaidDomains; clients: string[] };
  /** This client's other invoices to the broker in the last year. */
  counts: { paid: number; open: number; older: number };
}

export interface PaidDomains {
  /** Paid rate cons that could be read. */
  read: number;
  /** How many of them show each domain. */
  count: Map<string, number>;
  /** Where they were read, in words. */
  source: string;
}

/** What a run remembers, so a broker with many invoices is looked up once. */
export interface HistoryCache {
  byBroker: Map<string, Promise<PaidHistory>>;
  domains: Map<string, Promise<PaidDomains>>;
}
export const newHistoryCache = (): HistoryCache => ({ byBroker: new Map(), domains: new Map() });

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
  /** What is known about brokers (their names and approved domains), to find a similar one. */
  facts: BrokerFact[];
  /** The carrier's own email domains, left out of every list of domains. */
  ownDomains?: string[];
  /** Every client, to name the ones the learned history came from. */
  accounts: { id: number; label: string }[];
  history: HistoryCache;
}

async function askInventory(pages: string[]): Promise<Record<string, unknown>> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('rate-con-ai', { body: { mode: 'inventory', pages, want: ['broker'], ...chosenModel('read') } });
  const payload = data as { fields?: Record<string, unknown>; error?: string } | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) throw new Error('The AI could not be reached');
  return payload?.fields ?? {};
}

const list = (items: string[]) => (items.length ? items.join(', ') : 'none');
const since = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const newestFirst = (a: PaidItem, b: PaidItem) => (b.invoice.invoiceDate ?? '').localeCompare(a.invoice.invoiceDate ?? '');

/**
 * The broker's recent paid invoices: this client's from the portal, and what the learning already holds about the
 * broker at every other client (their paid rate cons' domains, and load numbers), which is one database query and no
 * portal login.
 */
async function gatherPaid(ctx: Pick<DeepContext, 'account' | 'row' | 'accounts' | 'history'>): Promise<PaidHistory> {
  const { account, row, history } = ctx;
  const key = brokerKey(row.customer);
  const cacheKey = `${account.id}:${key}`;
  const known = history.byBroker.get(cacheKey);
  if (known) return known;
  const work = (async (): Promise<PaidHistory> => {
    const { invoices } = await searchPortalInvoices({ accountId: account.id, debtorName: row.customer.trim(), lastYear: true });
    const split = splitInvoices(invoices, row.customer);
    // This very invoice is open: it is not its own history.
    const counts = { paid: split.paid.length, open: split.open.filter((i) => i.invoiceKey !== row.invoice_key).length, older: split.older };
    const own: PaidItem[] = split.paid.map((invoice) => ({ accountId: account.id, label: account.label, invoice }));
    const within = (days: number) => own.filter((i) => !i.invoice.invoiceDate || i.invoice.invoiceDate >= since(days));
    let days = RECENT_DAYS;
    let items = within(RECENT_DAYS);
    if (items.length < FEWEST_PAID) {
      days = WIDER_DAYS;
      items = within(WIDER_DAYS);
    }
    items.sort(newestFirst);

    // What the learning holds about this broker at every client.
    const labelOf = new Map(ctx.accounts.map((a) => [a.id, a.label]));
    const ledger = await brokerLedger(key).catch(() => ({ reads: [], loads: [] }));
    const others = ledger.reads.filter((r) => r.accountId !== account.id);
    const count = new Map<string, number>();
    for (const r of others) for (const d of new Set(r.domains)) count.set(d, (count.get(d) ?? 0) + 1);
    const clients = [...new Set(others.map((r) => labelOf.get(r.accountId) ?? `client ${r.accountId}`))];
    const domains: PaidDomains = { read: others.length, count, source: `${clients.length} other client${clients.length === 1 ? '' : 's'} (${clients.slice(0, 4).join(', ')}${clients.length > 4 ? '…' : ''}), from the paid invoices already learned` };

    // Load numbers: this client's when it has enough; else the newest few learned at each other client.
    let loads = items.map((i) => i.invoice.poId);
    let from = 'this client';
    if (items.length < FEWEST_PAID) {
      const perClient = new Map<number, string[]>();
      for (const l of ledger.loads) {
        if (l.accountId === account.id) continue;
        const have = perClient.get(l.accountId) ?? [];
        if (have.length < 3) perClient.set(l.accountId, [...have, l.load]);
      }
      const learned = [...perClient.values()].flat();
      if (learned.length > 0) {
        loads = [...loads, ...learned];
        from = `${items.length ? 'this client and ' : ''}${perClient.size} other client${perClient.size === 1 ? '' : 's'}`;
      }
    }
    return { items, loads, days, from, ledger: { domains, clients }, counts };
  })();
  history.byBroker.set(cacheKey, work);
  work.catch(() => history.byBroker.delete(cacheKey));
  return work;
}

/** The domains on the broker's paid rate cons: this client's last few read now, or else the learned ones from other clients. */
async function paidDomainsOf(ctx: Pick<DeepContext, 'account' | 'row' | 'invoicePages' | 'history' | 'ownDomains'>, paid: PaidHistory): Promise<PaidDomains> {
  const key = `${ctx.account.id}:${brokerKey(ctx.row.customer)}`;
  const known = ctx.history.domains.get(key);
  if (known) return known;
  const work = (async (): Promise<PaidDomains> => {
    const out: PaidDomains = { read: 0, count: new Map(), source: 'this client' };
    for (const item of paid.items) {
      if (out.read >= READ_PAID) break;
      const { result } = await readInvoiceFiles(item.accountId, { invoiceKey: item.invoice.invoiceKey, invoiceNo: item.invoice.invoiceNo }, { keepScans: true });
      if (result.kind !== 'doc') continue;
      const rateCon = valuePages(markInvoicePages(result.pages, ctx.invoicePages));
      if (rateCon.length === 0) continue;
      out.read += 1;
      for (const d of new Set(findPageDomains(rateCon).filter((f) => !isCarriersDomain(f.domain, ctx.row.customer, item.label) && !(ctx.ownDomains ?? []).includes(f.domain)).map((f) => f.domain))) {
        out.count.set(d, (out.count.get(d) ?? 0) + 1);
      }
    }
    // Too few read here: the other clients' learned paid invoices say what this broker's rate cons show.
    return out.read >= 2 || paid.ledger.domains.read < 2 ? out : paid.ledger.domains;
  })();
  ctx.history.domains.set(key, work);
  work.catch(() => ctx.history.domains.delete(key));
  return work;
}

const windowWords = (days: number) => (days > 100 ? 'last 6 months' : 'last 2 months');

export async function deepCheck(ctx: DeepContext): Promise<InvoiceOutcome> {
  const { account, row, outcome, system } = ctx;
  const steps: AuditStep[] = [];
  const evidence: Evidence = { aiFoundSystemDomain: false, aiFoundNone: false, sequence: 'unknown', paidDomains: 'unknown', logo: 'none', systemEmpty: system.length === 0, otherName: Boolean(outcome.otherName), nameMatches: Boolean(outcome.nameMatches) };

  steps.push({
    title: '1. Domain on the rate con against the system',
    status: system.length === 0 ? 'skipped' : 'fail',
    detail: `The system holds ${(outcome.expected ?? []).length ? list(outcome.expected ?? []) : 'no domain'} for ${row.customer.trim()}; the first reading found ${list(outcome.found ?? [])} on the rate con. ${outcome.message}`.trim(),
  });

  // 2. The AI lists every email on the rate con, to see whether the reader missed one.
  try {
    const fields = await askInventory(ctx.rateConText);
    const domains = checkInventory(fields, ctx.rateConText.join(' '), ctx.ownDomains ?? []);
    const missed = domains.filter((d) => !(outcome.found ?? []).includes(d));
    evidence.aiFoundSystemDomain = domains.some((d) => system.map((s) => s.toLowerCase()).includes(d));
    // With no domain in the system there is nothing the AI could have failed to find.
    evidence.aiFoundNone = system.length > 0 && !evidence.aiFoundSystemDomain;
    steps.push({
      title: '2. AI reads the rate con again for every email',
      status: evidence.aiFoundSystemDomain ? 'pass' : 'fail',
      detail: `The AI lists ${list(domains)} (words checked against the page). ${missed.length ? `The first reading missed: ${missed.join(', ')}. ` : 'It found nothing the first reading had not. '}${evidence.aiFoundSystemDomain ? 'The system’s domain is among them.' : system.length ? `None is ${list(system)}.` : 'The system holds no domain to look for.'}`,
    });
  } catch (err) {
    steps.push({ title: '2. AI reads the rate con again for every email', status: 'skipped', detail: `Not done: ${err instanceof Error ? err.message : 'the AI could not be reached'}.` });
  }
  if (evidence.aiFoundSystemDomain) {
    const verdict = decide(evidence);
    return withDeepCheck(outcome, [...steps, matchSummary(evidence, verdict)], verdict);
  }

  // 3 and 4. The broker's paid invoices: this client's, or other clients' when it has too few.
  try {
    const paid = await gatherPaid(ctx);
    const fit = sequenceFit(ctx.loadNo, paid.loads, candidateLoads(ctx.rateConText));
    evidence.sequence = fit.status;
    steps.push({
      title: `3. Load number against the broker’s paid invoices (${windowWords(paid.days)})`,
      status: fit.status === 'fits' ? 'pass' : fit.status === 'unlike' ? 'fail' : 'skipped',
      detail: `${fit.detail} Paid invoices from ${paid.from}.`,
    });

    const domains = await paidDomainsOf(ctx, paid);
    const mine = outcome.found ?? [];
    const seen = [...domains.count.keys()];
    if (mine.length === 0) {
      // A rate con with no email address says nothing about its layout.
      steps.push({ title: '4. Layout: the domains on the broker’s paid rate cons', status: 'skipped', detail: `This rate con shows no email domain to compare. The broker's paid rate cons (${domains.source}) show ${list(seen)}.` });
    } else if (domains.read >= 2 && seen.length > 0) {
      const shared = mine.filter((d) => domains.count.has(d));
      evidence.paidDomains = shared.length > 0 ? 'same' : 'different';
      steps.push({
        title: '4. Layout: the domains on the broker’s paid rate cons',
        status: shared.length > 0 ? 'pass' : 'fail',
        detail: `${domains.read} paid rate cons (${domains.source}) show ${list(seen)}; this one shows ${list(mine)}${shared.length > 0 ? `, which they share (${list(shared)})` : ', none of which they show'}.`,
      });
    } else {
      steps.push({ title: '4. Layout: the domains on the broker’s paid rate cons', status: 'skipped', detail: domains.read < 2 ? `Only ${domains.read} paid rate con could be read (${domains.source}).` : 'The paid rate cons showed no domain.' });
    }
  } catch (err) {
    steps.push({ title: '3. Load number against the broker’s paid invoices', status: 'skipped', detail: `Not done: ${err instanceof Error ? err.message : 'the portal could not be searched'}.` });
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

  // 6. This client and this broker: billed before, and paid? A broker with 1 or 2 invoices may well be a mistake.
  try {
    const paid = await gatherPaid(ctx);
    const rel = relationship(paid.counts, row.customer.trim());
    evidence.relationship = rel.status;
    steps.push({ title: '6. Has this client worked with this broker before?', status: rel.status === 'established' ? 'pass' : 'fail', detail: rel.detail });
  } catch {
    steps.push({ title: '6. Has this client worked with this broker before?', status: 'skipped', detail: 'The portal could not be searched.' });
  }

  // 7. How often invoices billed to this broker were confirmed to be the wrong broker, here and at other clients.
  try {
    const rec = await wrongRecord(key, account.id, brokerKey);
    evidence.markedWrong = rec.wrongHere + rec.wrongElsewhere;
    steps.push({
      title: '7. Times this broker was confirmed wrong',
      status: evidence.markedWrong >= 2 ? 'fail' : 'info',
      detail: evidence.markedWrong === 0 && rec.falseAlarms === 0 ? 'Nobody has decided about an invoice to this broker yet.' : `Confirmed wrong ${rec.wrongHere} time${rec.wrongHere === 1 ? '' : 's'} at this client and ${rec.wrongElsewhere} time${rec.wrongElsewhere === 1 ? '' : 's'} at ${rec.clientsElsewhere} other client${rec.clientsElsewhere === 1 ? '' : 's'}; flagged and then marked fine ${rec.falseAlarms} time${rec.falseAlarms === 1 ? '' : 's'}.`,
    });
  } catch {
    steps.push({ title: '7. Times this broker was confirmed wrong', status: 'skipped', detail: 'The record could not be read.' });
  }

  // 8. A similar broker: the invoice may belong to one with a name like this.
  const names = new Map(ctx.facts.map((f) => [f.brokerKey, f.brokerName]));
  const known = [...names].map(([k, name]) => ({ key: k, name }));
  const similar = similarBrokers(known, [row.customer, ...(outcome.otherName ? [outcome.otherName] : [])], [key]);
  if (similar.length === 0) {
    steps.push({ title: '8. Similar brokers', status: 'skipped', detail: 'No broker with a similar name is known to the system.' });
  } else {
    const onRc = new Set(outcome.found ?? []);
    const lines = similar.map((s) => {
      const domains = ctx.facts.filter((f) => f.kind === 'domain' && f.status === 'confirmed' && f.brokerKey === s.key).map((f) => f.value);
      const hit = domains.filter((d) => onRc.has(d));
      if (hit.length) evidence.similarOnRc = true;
      return `${s.name}${domains.length ? ` (domain ${domains.join(', ')}${hit.length ? ` — ${hit.join(', ')} is on this rate con` : ''})` : ''}`;
    });
    steps.push({ title: '8. Similar brokers', status: evidence.similarOnRc ? 'fail' : 'info', detail: `Brokers with a similar name: ${lines.join('; ')}.${evidence.similarOnRc ? ' This invoice may belong to that broker.' : ''}` });
  }

  const verdict = decide(evidence);
  return withDeepCheck(outcome, [...steps, matchSummary(evidence, verdict)], verdict);
}

// ---- a broker with no domain in the system ----

const squashed = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * A broker the system holds no domain for: what its paid rate cons usually show (at this client, or others when this
 * one has too few). A domain on most of them and on this one too, that carries a word of the broker's name, is offered
 * for approval.
 */
export async function setupLook(ctx: Pick<DeepContext, 'account' | 'row' | 'outcome' | 'invoicePages' | 'accounts' | 'history' | 'ownDomains'>): Promise<InvoiceOutcome> {
  const { outcome, row } = ctx;
  const steps: AuditStep[] = [
    { title: '1. Domain on the rate con against the system', status: 'skipped', detail: `The system holds no approved domain for ${row.customer.trim()}. The rate con shows: ${list(outcome.found ?? [])}.` },
  ];
  let paid: PaidHistory;
  let domains: PaidDomains;
  try {
    paid = await gatherPaid(ctx);
    domains = await paidDomainsOf(ctx, paid);
  } catch (err) {
    steps.push({ title: '2. Domains on the broker’s paid rate cons', status: 'skipped', detail: `Not done: ${err instanceof Error ? err.message : 'the portal could not be searched'}.` });
    return { ...outcome, audit: steps };
  }
  const title = `2. Domains on the broker’s paid rate cons (${windowWords(paid.days)})`;
  if (domains.read === 0) {
    steps.push({ title, status: 'skipped', detail: `No paid rate con could be read here or in what the learning holds from other clients (${paid.items.length} paid invoice${paid.items.length === 1 ? '' : 's'} at this client; ${paid.ledger.clients.length} other client${paid.ledger.clients.length === 1 ? '' : 's'} with learned invoices).` });
    return { ...outcome, audit: steps };
  }
  const usual = [...domains.count].sort((a, b) => b[1] - a[1]);
  steps.push({ title, status: 'info', detail: `${domains.read} paid rate con${domains.read === 1 ? '' : 's'} read (${domains.source}): ${usual.map(([d, n]) => `${d} on ${n}`).join(', ') || 'no domain'}.` });
  const words = row.customer.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !['inc', 'llc', 'the', 'dba', 'corp', 'ltd', 'logistics', 'freight', 'transport', 'transportation', 'trucking', 'group', 'services'].includes(w));
  const here = new Set(outcome.found ?? []);
  const candidates = usual.filter(([d, n]) => n >= 2 && n * 2 >= domains.read && here.has(d) && words.some((w) => squashed(d).includes(w)));
  if (candidates.length === 1) {
    const [domain, n] = candidates[0];
    steps.push({ title: '3. Suggested domain', status: 'pass', detail: `${domain} is on ${n} of ${domains.read} paid rate cons of ${row.customer.trim()}, is on this one, and carries the broker’s name. Approve it to settle this broker.` });
    return { ...outcome, level: 'warning', kind: 'new_domain', label: 'New domain?', found: [domain], aiNote: `${domain} is on ${n} of ${domains.read} paid rate cons`, message: `${domain} is on ${n} of ${domains.read} recent paid rate cons of ${row.customer.trim()}: approve it as the broker's domain.`, audit: steps };
  }
  steps.push({ title: '3. Suggested domain', status: 'skipped', detail: candidates.length > 1 ? `Several domains qualify (${candidates.map((c) => c[0]).join(', ')}): a person picks.` : 'No domain is both usual on the paid rate cons and on this one with the broker’s name in it.' });
  return { ...outcome, audit: steps };
}

/**
 * Brokers that share an email domain with the billed one: other brokers' domain facts (confirmed, or seen on their own
 * invoices and not rejected) for a domain on this rate con, other than the billed broker's own company.
 */
export function sharedDomainBrokers(billed: string, found: string[], facts: BrokerFact[]): { key: string; name: string; domains: string[] }[] {
  const mine = brokerKey(billed);
  const out = new Map<string, { key: string; name: string; domains: string[] }>();
  for (const f of facts) {
    if (f.kind !== 'domain' || (f.status !== 'confirmed' && f.status !== 'candidate') || !found.includes(f.value)) continue;
    if (f.brokerKey === mine || sameCompany(f.brokerName, billed) || sameCompany(billed, f.brokerName)) continue;
    const have = out.get(f.brokerKey) ?? { key: f.brokerKey, name: f.brokerName, domains: [] };
    if (!have.domains.includes(f.value)) have.domains.push(f.value);
    out.set(f.brokerKey, have);
  }
  return [...out.values()].slice(0, 3);
}

const times = (n: number) => `${n} invoice${n === 1 ? '' : 's'}`;

/**
 * An invoice whose rate con domain matched, but the domain is shared with another broker (RXO Freight Forwarding and
 * RXO Capacity Solutions both use rxo.com). When this client has never billed the broker on the invoice, it may have
 * been billed to the wrong sibling: say so, with the client's history with each, and ask for a double check.
 */
export async function sharedDomainLook(ctx: Pick<DeepContext, 'account' | 'row' | 'outcome' | 'pages' | 'facts' | 'accounts' | 'history'>): Promise<InvoiceOutcome> {
  const { row, outcome } = ctx;
  const found = outcome.found ?? [];
  const siblings = sharedDomainBrokers(row.customer, found, ctx.facts);
  if (siblings.length === 0) return outcome;
  const billed = row.customer.trim();
  const mine = await gatherPaid(ctx);
  const total = mine.counts.paid + mine.counts.open + mine.counts.older;
  // The client has billed this broker before: the shared domain is nothing to worry about.
  if (total > 0) return outcome;
  const lines: string[] = [];
  const rcPages = valuePages(ctx.pages);
  for (const s of siblings) {
    const sibling = await gatherPaid({ ...ctx, row: { ...ctx.row, customer: s.name } }).catch(() => null);
    const n = sibling ? sibling.counts.paid + sibling.counts.open + sibling.counts.older : null;
    const named = companyMentioned(s.name, rcPages, []);
    lines.push(`${s.name} (${s.domains.join(', ')}): ${n == null ? 'this client’s history could not be looked up' : `${times(n)} with this client in the last year`}${named ? '; its name is on the rate con' : ''}`);
  }
  const names = siblings.map((s) => s.name).join(' / ');
  const message = `${found.filter((d) => siblings.some((s) => s.domains.includes(d))).join(', ')} is shared with ${names}. This client has no other invoice to ${billed} in the last year, so it may never have worked with this broker. Please double check that the right broker was billed. ${lines.join('. ')}.`;
  return {
    ...outcome,
    level: 'warning',
    kind: 'shared_domain',
    label: 'Same domain, other broker?',
    message,
    compared: true,
    audit: [
      ...(outcome.audit ?? []),
      { title: 'Domain shared with another broker', status: 'fail', detail: `${message}` },
      { title: `This client’s history with ${billed}`, status: 'fail', detail: relationship(mine.counts, billed).detail },
    ],
  };
}
