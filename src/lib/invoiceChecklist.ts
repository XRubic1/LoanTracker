/**
 * The daily check of one invoice as a checklist: what the system says against what the rate confirmation (RC) says,
 * then the BOL against the RC. Each line is a pass, a fail, something to look at, or no data. Pure: it only arranges
 * what the check already read and decided.
 */
import type { BolFinding, BolPicture, BolReport } from '@/lib/bolCheck';
import { isFreeMail, isIgnoredDomain } from '@/lib/brokerDomains';
import type { BrokerFact } from '@/lib/brokerKnowledge';
import { ACCEPT_AFTER, pairSignature, pairStanding, type Pairs } from '@/lib/pairs';
import { brokerKey } from '@/lib/rateConRules';
import { AUTO_APPROVE_MIN } from '@/lib/autoConfirm';

export type CheckStatus = 'pass' | 'fail' | 'look' | 'info' | 'nodata';

export interface CheckRow {
  label: string;
  /** The left column: what the system has (the portal's invoice); in the BOL section the rate con. */
  left?: string;
  /** The right column: what the rate con says; in the BOL section the BOL. */
  right?: string;
  status: CheckStatus;
  /** Why, when it is not a plain pass. */
  detail?: string;
  /** A one-click decision offered on this line. */
  action?: { kind: 'approve'; domain: string; label: string; title: string };
}

export interface CheckSection {
  title: string;
  /** The two columns' headings. */
  columns: [string, string];
  rows: CheckRow[];
}

/** What the daily check kept about one invoice, so the checklist can be drawn later. */
export interface InvoiceFacts {
  invoiceNo: string;
  /** The billed broker. */
  broker: string;
  /** The client (carrier) that billed it. */
  carrier: string;
  billed: { amount: number; load: string };
  rc: {
    state: 'read' | 'scan' | 'no_rate_con' | 'failed';
    amount: number | null;
    load: string | null;
    carrier: string | null;
    broker: string | null;
    loadOk: boolean | null;
    amountOk: boolean | null;
    carrierOk: boolean | null;
  };
  verdict: {
    level: 'ok' | 'warning' | 'error';
    label?: string;
    message: string;
    compared: boolean;
    expected?: string[];
    found?: string[];
    aiNote?: string;
    /** What kind of verdict it was, and the other company's name the AI read: what a person's decision is remembered against. */
    kind?: string;
    otherName?: string;
    audit?: { title: string; status: 'pass' | 'fail' | 'info' | 'skipped'; detail: string }[];
  };
}

const usd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const joined = (values: (string | null | undefined)[]) => [...new Set(values.map((v) => (v ?? '').trim()).filter(Boolean))].join(' / ');

/** The rows that go first: what failed, then what needs a look, then the rest in their own order. */
const RANK: Record<CheckStatus, number> = { fail: 0, look: 1, pass: 2, info: 3, nodata: 4 };
const failedFirst = (rows: CheckRow[]) => rows.map((r, i) => ({ r, i })).sort((a, b) => RANK[a.r.status] - RANK[b.r.status] || a.i - b.i).map((x) => x.r);

function systemSection(f: InvoiceFacts): CheckSection {
  const rows: CheckRow[] = [];
  const read = f.rc.state === 'read';
  const stateText = { read: 'Read', scan: 'A scan the text reader could not read', no_rate_con: 'No rate confirmation in the documents', failed: 'The documents could not be read' }[f.rc.state];
  rows.push({ label: 'Rate con in documents', right: stateText, status: read ? 'pass' : f.rc.state === 'no_rate_con' ? 'fail' : 'nodata' });

  const v = f.verdict;
  rows.push({
    label: 'Broker',
    left: f.broker,
    right: v.found?.length ? v.found.join(', ') : f.rc.broker ?? undefined,
    status: !v.compared ? 'nodata' : v.level === 'ok' ? 'pass' : v.level === 'error' ? 'fail' : 'look',
    detail: v.compared && v.level !== 'ok' ? v.message : undefined,
  });

  const carrierStatus: CheckStatus = !read ? 'nodata' : f.rc.carrierOk ? 'pass' : f.rc.carrier ? 'fail' : 'nodata';
  rows.push({ label: 'Carrier', left: f.carrier, right: f.rc.carrier ?? undefined, status: carrierStatus, detail: carrierStatus === 'fail' ? 'The carrier on the RC is not this client.' : undefined });

  let amountStatus: CheckStatus = 'nodata';
  let amountDetail: string | undefined;
  if (read && f.rc.amount != null) {
    const cents = Math.round(f.billed.amount * 100) - Math.round(f.rc.amount * 100);
    amountStatus = cents === 0 ? 'pass' : 'fail';
    if (cents !== 0) amountDetail = `Billed ${usd(Math.abs(cents) / 100)} ${cents > 0 ? 'more' : 'less'} than the RC.`;
  } else if (read && f.rc.amountOk) {
    amountStatus = 'pass';
    amountDetail = 'The billed amount is written on the RC.';
  }
  rows.push({ label: 'Amount', left: usd(f.billed.amount), right: f.rc.amount != null ? usd(f.rc.amount) : undefined, status: amountStatus, detail: amountDetail });

  let loadStatus: CheckStatus = 'nodata';
  if (read && f.billed.load) loadStatus = f.rc.loadOk ? 'pass' : f.rc.loadOk === false && f.rc.load ? 'fail' : 'nodata';
  rows.push({ label: 'Load number', left: f.billed.load || undefined, right: f.rc.load ?? undefined, status: loadStatus, detail: f.billed.load ? undefined : 'The system has no load number for this invoice.' });

  return { title: 'System ↔ rate con', columns: ['System', 'Rate con'], rows: failedFirst(rows) };
}

function auditSection(f: InvoiceFacts): CheckSection | null {
  const audit = f.verdict.audit ?? [];
  if (audit.length === 0) return null;
  const rows: CheckRow[] = audit.map((a) => ({ label: a.title, status: a.status === 'pass' ? 'pass' : a.status === 'fail' ? 'fail' : 'info', detail: a.detail }));
  return { title: 'Broker checks', columns: ['', ''], rows: failedFirst(rows) };
}

const placeOf = (p: BolPicture['shipper']) => (p ? [p.city, p.state].filter(Boolean).join(', ') : '');
const rcRow = (report: BolReport, field: string) => report.rc.find((r) => r.field === field)?.used;
const dash = (s: string | undefined) => (!s || s === '–' ? undefined : s);
const levelOf = (f: BolFinding): CheckStatus => (f.level === 'warning' ? 'fail' : 'look');

export function bolSection(report: BolReport | null | undefined): CheckSection | null {
  if (!report) return null;
  const title = 'BOL ↔ rate con';
  const columns: [string, string] = ['Rate con', 'BOL'];
  const compared = report.status === 'matches' || report.status === 'differs';
  if (!compared) {
    const why = { no_bol: 'No page in the documents looks like a BOL.', rc_incomplete: 'The rate con’s pickup and delivery could not be established.', unreadable: 'The BOL could not be read.', failed: 'The BOL check could not be done.', matches: '', differs: '' }[report.status];
    return { title, columns, rows: [{ label: 'BOL matches rate con', status: 'nodata', detail: report.note || why }] };
  }
  const bols = report.pictures.filter((p) => p.isBol && p.legible !== false);
  const by = (topic: BolFinding['topic'], test?: (f: BolFinding) => boolean) => report.findings.filter((f) => f.topic === topic && (!test || test(f)));
  const row = (label: string, other: string | undefined, bol: string | undefined, found: BolFinding[]): CheckRow => {
    if (found.length) return { label, left: other, right: bol, status: found.some((f) => f.level === 'warning') ? 'fail' : 'look', detail: found.map((f) => f.text).join(' ') };
    return { label, left: other, right: bol, status: other && bol ? 'pass' : 'nodata' };
  };
  const weights = bols.map((b) => b.weight).filter((w): w is number => w != null);
  const pieces = bols.map((b) => b.pieces).filter((p): p is number => p != null);
  const rcDates = (field: string) => dash(joined([...(rcRow(report, field) ?? '').matchAll(/\d{4}-\d{2}-\d{2}/g)].map((m) => m[0])));
  const rcPlaces = (field: string) => dash(joined((rcRow(report, field) ?? '').split(' / ').map((s) => s.split(' · ')[0])));
  const rows: CheckRow[] = [
    row('Pickup location', rcPlaces('Pickup'), dash(joined(bols.map((b) => placeOf(b.shipper)))), by('place', (f) => /BOL's shipper|leg before/.test(f.text))),
    row('Drop-off location', rcPlaces('Delivery'), dash(joined(bols.map((b) => placeOf(b.consignee)))), by('place', (f) => /BOL's consignee/.test(f.text))),
    row('Ship date', rcDates('Pickup'), dash(joined(bols.map((b) => b.shipDate))), by('date', (f) => /shipped/.test(f.text))),
    row('Delivery date', rcDates('Delivery'), dash(joined(bols.map((b) => b.deliveryDate))), by('date', (f) => /delivery on/.test(f.text))),
    row('Load / reference #', dash(joined([rcRow(report, 'Load #'), rcRow(report, 'Other numbers')].map(dash))), dash(joined(bols.flatMap((b) => b.references ?? []))), by('reference')),
    row('Weight', dash(rcRow(report, 'Weight')), weights.length ? `${Math.round(weights.reduce((a, b) => a + b, 0)).toLocaleString('en-US')} lb` : undefined, by('weight')),
    row('Pieces', dash(rcRow(report, 'Pieces')), pieces.length ? String(pieces.reduce((a, b) => a + b, 0)) : undefined, by('pieces')),
    row('Commodity', dash(rcRow(report, 'Commodity')), dash(joined(bols.map((b) => b.commodity))), by('commodity')),
  ];
  // The load reference is only worth a pass when one of the BOL's numbers is the RC's.
  const refs = rows[4];
  if (refs.status === 'pass' && refs.left && refs.right) {
    const mine = squash(refs.left);
    if (!(refs.right.split(' / ').some((b) => squash(b).length >= 4 && mine.includes(squash(b))))) refs.status = 'look';
  }
  const signed = (label: string, key: 'shipperSigned' | 'receiverSigned'): CheckRow => {
    const values = bols.map((b) => b[key]).filter((v) => v != null);
    if (values.length === 0) return { label, left: '', status: 'nodata' };
    const found = by('signature', (f) => f.text.toLowerCase().includes(key === 'shipperSigned' ? 'shipper' : 'receiver'));
    return found.length ? { label, left: '', right: 'Not signed', status: levelOf(found[0]), detail: found[0].text } : { label, left: '', right: 'Signed', status: 'pass' };
  };
  rows.push(signed('Shipper signed', 'shipperSigned'), signed('Receiver signed', 'receiverSigned'));
  return { title, columns, rows: failedFirst(rows) };
}

/** What the app has learned so far, to show next to what this invoice's rate con showed. */
export interface Knowledge {
  facts: BrokerFact[];
  pairs?: Pairs;
}

/** The domains the rate con showed, and where each stands for this broker; and what people decided about this pairing. */
export function learnedSection(f: InvoiceFacts, k: Knowledge | undefined): CheckSection | null {
  if (!k) return null;
  const key = brokerKey(f.broker);
  const inSystem = new Set((f.verdict.expected ?? []).map((d) => d.toLowerCase()));
  const rows: CheckRow[] = [];
  for (const domain of [...new Set((f.verdict.found ?? []).map((d) => d.toLowerCase()))].slice(0, 8)) {
    if (isFreeMail(domain) || isIgnoredDomain(domain)) continue;
    const fact = k.facts.find((x) => x.kind === 'domain' && x.brokerKey === key && x.value === domain);
    const approve = { kind: 'approve' as const, domain, label: 'Approve', title: `Approve ${domain} as ${f.broker}'s own domain` };
    if (inSystem.has(domain)) rows.push({ label: domain, left: 'In the system for this broker', status: 'pass' });
    else if (fact?.status === 'confirmed') rows.push({ label: domain, left: fact.auto ? 'Confirmed automatically' : 'Confirmed by a person', status: 'pass' });
    else if (fact?.status === 'rejected') rows.push({ label: domain, left: 'Rejected: not this broker’s', status: 'fail' });
    else if (fact?.status === 'ignored') rows.push({ label: domain, left: 'Ignored: not a broker’s domain', status: 'info' });
    else if (fact) {
      rows.push({
        label: domain,
        left: `Candidate · ${fact.invoices} invoice${fact.invoices === 1 ? '' : 's'} · ${fact.batches} batch${fact.batches === 1 ? '' : 'es'}`,
        status: 'look',
        detail: `Not trusted yet. It becomes the broker's when you approve it, or by itself once it is on ${AUTO_APPROVE_MIN} of the broker's paid invoices (80% or more).`,
        action: approve,
      });
    } else rows.push({ label: domain, left: 'New: not seen before for this broker', status: 'look', action: approve });
  }
  const signature = f.verdict.level === 'ok' ? null : pairSignature({ kind: f.verdict.kind as never, found: f.verdict.found, otherName: f.verdict.otherName });
  if (signature && k.pairs) {
    const seen = pairStanding(k.pairs, f.broker, signature);
    const ok = seen?.ok ?? 0;
    const wrong = seen?.wrong ?? 0;
    rows.push({
      label: 'Marked fine before',
      left: `${ok}× fine · ${wrong}× wrong`,
      right: `settled after ${ACCEPT_AFTER}× fine`,
      status: wrong > 0 && ok === 0 ? 'fail' : ok >= ACCEPT_AFTER && wrong === 0 ? 'pass' : ok > 0 || wrong > 0 ? 'look' : 'nodata',
    });
  }
  return rows.length ? { title: 'Learned about this broker', columns: ['Status', ''], rows } : null;
}

/** Every section of one invoice's checklist, with the BOL's when the BOL check was made. */
export function buildChecklist(facts: InvoiceFacts, bol?: BolReport | null, knowledge?: Knowledge): CheckSection[] {
  return [systemSection(facts), auditSection(facts), learnedSection(facts, knowledge), bolSection(bol)].filter((s): s is CheckSection => s != null);
}

export interface CheckCounts {
  pass: number;
  fail: number;
  look: number;
  nodata: number;
}

export function countChecks(sections: CheckSection[]): CheckCounts {
  const out: CheckCounts = { pass: 0, fail: 0, look: 0, nodata: 0 };
  for (const s of sections) for (const r of s.rows) if (r.status === 'pass') out.pass += 1; else if (r.status === 'fail') out.fail += 1; else if (r.status === 'look') out.look += 1; else if (r.status === 'nodata') out.nodata += 1;
  return out;
}
