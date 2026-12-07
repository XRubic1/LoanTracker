/**
 * Daily client summary: the rules, as plain functions (no database, no portal, no AI), so they can be tested.
 * The edge function client-daily imports this file (keep it free of '@/' imports).
 *
 * What is arithmetic is worked out here (age, 60 / 80 day marks, unpaid, 14 days without a reply, money at risk).
 * The AI only reads the free text of the invoice notes; groundReading() throws away anything it says that is not
 * backed by words really written in those notes.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
/** Older than this (days): an invoice with no carrier response needs an account executive. */
export const AE_INVOICE_DAYS = 60;
/** A carrier contacted for more than this many days with no reply needs an account executive. */
export const AE_CONTACT_DAYS = 14;
/** From this age an invoice with no payment information is flagged; the closer to 80 the higher it ranks. */
export const NO_PAYMENT_FROM = 61;
export const NEAR_80_FROM = 70;
export const CLOSE_AT = 80;
/** Notes are read for open invoices at least this old (younger ones are only aged, never read). */
export const MIN_READ_DAYS = 21;
/** The most invoices of one client whose notes are read in a run (the oldest first). */
export const MAX_READ = 100;

export type BucketKey = 'd0_30' | 'd31_60' | 'd61_79' | 'd80_plus';
export const BUCKETS: { key: BucketKey; label: string }[] = [
  { key: 'd0_30', label: '0–30' },
  { key: 'd31_60', label: '31–60' },
  { key: 'd61_79', label: '61–79' },
  { key: 'd80_plus', label: '80+' },
];

export type FindingKind = 'claim' | 'chargeback' | 'chargeback_risk' | 'ae_assist' | 'no_payment' | 'paperwork' | 'broker_risk';
export type Severity = 'high' | 'medium' | 'low';
export const KINDS: FindingKind[] = ['claim', 'chargeback', 'chargeback_risk', 'ae_assist', 'no_payment', 'paperwork', 'broker_risk'];
export const KIND_LABEL: Record<FindingKind, string> = {
  claim: 'Claim',
  chargeback: 'Chargeback',
  chargeback_risk: 'Chargeback risk',
  ae_assist: 'A/E needed',
  no_payment: 'No payment info',
  paperwork: 'Paperwork',
  broker_risk: 'Broker at risk',
};
/** What the AI may report from notes. The rest of the kinds are worked out in code. */
export type IssueKind = 'claim' | 'chargeback' | 'chargeback_risk' | 'paperwork' | 'broker_risk';
export const ISSUE_KINDS: IssueKind[] = ['claim', 'chargeback', 'chargeback_risk', 'paperwork', 'broker_risk'];

// ---------- dates and money ----------

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDay = (value: unknown): value is string => typeof value === 'string' && ISO.test(value) && !Number.isNaN(Date.parse(value));

/** Whole days from `from` to `to` (YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS);
}

export const ageDays = (invoiceDate: string, today: string): number => Math.max(0, daysBetween(invoiceDate, today));

export const cents = (n: number): number => Math.round(n * 100) / 100;

export function bucketOf(days: number): BucketKey {
  if (days <= 30) return 'd0_30';
  if (days <= 60) return 'd31_60';
  if (days < CLOSE_AT) return 'd61_79';
  return 'd80_plus';
}

export type Buckets = Record<BucketKey, { n: number; amount: number }>;

export function agingBuckets(invoices: { days: number; balance: number }[]): Buckets {
  const out: Buckets = { d0_30: { n: 0, amount: 0 }, d31_60: { n: 0, amount: 0 }, d61_79: { n: 0, amount: 0 }, d80_plus: { n: 0, amount: 0 } };
  for (const i of invoices) {
    const b = out[bucketOf(i.days)];
    b.n += 1;
    b.amount = cents(b.amount + i.balance);
  }
  return out;
}

/** "Adams Express, LLC" and "ADAMS EXPRESS" are the same broker. */
export function brokerKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(llc|l l c|inc|incorporated|corp|corporation|co|company|ltd|lp|llp)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------- invoices and notes ----------

export interface OpenInvoiceRow {
  invoiceKey: number;
  invoiceNo: string;
  broker: string;
  amount: number;
  balance: number;
  /** YYYY-MM-DD */
  date: string;
  days: number;
}

export interface NoteRow {
  date: string | null;
  note: string;
  response: string;
}

/** No payment is on record when the balance is still the whole invoice (nothing has been applied to it). */
export const unpaid = (i: { amount: number; balance: number }): boolean => i.balance >= i.amount - 0.005;

export interface ReadIssue {
  kind: IssueKind;
  /** Dollars the notes say the problem is about; null when they say none. */
  amount: number | null;
  text: string;
  quote: string;
  /** Date of the note the quote is from (set when reading; older saved readings have none). */
  date?: string | null;
}

/** What the AI took from one invoice's notes, after groundReading() has checked it. */
export interface Reading {
  /** Which version of the reading rules made this: an older one is read again. */
  v?: number;
  /** The invoice has no notes at all. */
  noNotes: boolean;
  issues: ReadIssue[];
  /** Dates the carrier was contacted, and dates the carrier answered (each one is the date of a real note). */
  contacts: string[];
  responses: string[];
  contactQuote: string;
  /** The notes give payment information (a pay date, a remittance, a payment promised or sent). */
  payment: { info: boolean; date: string | null; quote: string; /** Date of the note that says it. */ noteDate?: string | null };
  summary: string;
}

/** Bump when the reading rules change so saved readings are made again. */
export const READING_VERSION = 4;

export const emptyReading = (noNotes: boolean): Reading => ({
  v: READING_VERSION,
  noNotes,
  issues: [],
  contacts: [],
  responses: [],
  contactQuote: '',
  payment: { info: false, date: null, quote: '' },
  summary: '',
});

// ---------- grounding the AI ----------

/** Lower case, letters and digits only, one space between words: so a quote still matches after the AI changes spacing or punctuation. */
export const normalizeText = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9$.,% ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Words that may follow a pay date in a note ("12/23 via TPay"). */
const PAY_DATE_WORDS = new Set(['via', 'by', 'on', 'tpay', 't-pay', 'triumph', 'triumphpay', 'ach', 'check', 'chk', 'wire', 'eft', 'pay', 'paid', 'payment', 'w/p', 'wp', 'will', 'scheduled', 'sched', 'card', 'ucard', 'direct', 'deposit', 'dd', 'quickpay', 'quick']);

/**
 * A note that is a date, alone or with a word like "via TPay" ("12/15/2026", "12/23 via TPay"), is how the portal
 * records the date the debtor will pay. The newest such note, or null. A date without a year takes the year of the note.
 */
export function bareDatePayment(notes: NoteRow[]): { date: string; quote: string; noteDate: string | null } | null {
  let found: { date: string; quote: string; noteDate: string | null } | null = null;
  for (const n of notes) {
    const m = /^\s*(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\s*(.*)$/.exec(n.note);
    if (!m || m[4].length > 30) continue;
    const rest = m[4].toLowerCase().split(/[^a-z/-]+/).filter(Boolean);
    if (!rest.every((w) => PAY_DATE_WORDS.has(w))) continue;
    const noteYear = Number((n.date ?? '').slice(0, 4)) || new Date().getUTCFullYear();
    let year = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : noteYear;
    let iso = `${year}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    // No year and the date is long before the note: it means next year.
    if (!m[3] && n.date && isIsoDay(iso) && daysBetween(iso, n.date) > 60) iso = `${year + 1}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    if (!isIsoDay(iso)) continue;
    if (!found || (n.date ?? '') >= (found.noteDate ?? '')) found = { date: iso, quote: n.note.trim(), noteDate: n.date };
  }
  return found;
}

/** The date of the newest note that contains the quote (null when none is dated). */
export function dateOfQuote(quote: string, notes: NoteRow[]): string | null {
  const q = normalizeText(quote);
  const dates = notes.filter((n) => n.date && normalizeText(`${n.note} ${n.response}`).includes(q)).map((n) => n.date as string);
  return dates.length ? dates.sort()[dates.length - 1] : null;
}

/** All the words of an invoice's notes as one string to check quotes against. */
export const notesText = (notes: NoteRow[]): string => normalizeText(notes.map((n) => `${n.note} ${n.response}`).join(' '));

/** A quote counts only when its words really are in the notes (and it is long enough to mean something). */
export function quoteIsInNotes(quote: string, text: string): boolean {
  const q = normalizeText(quote);
  return q.length >= 8 && text.includes(q);
}

/** Dollar figures written in a piece of text. */
export function moneyIn(text: string): number[] {
  const found: number[] = [];
  for (const m of text.matchAll(/\$?\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?/g)) {
    const n = Number(`${m[1].replace(/,/g, '')}${m[2] ?? ''}`);
    if (Number.isFinite(n)) found.push(n);
  }
  return found;
}

const RISK_WORDS = /dispute|deduct|short ?pay|charge ?back|claim|damag|refus|reject|den(y|ied)|contest|withh|offset|backcharge/i;

const short = (text: unknown, max: number): string => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});

/**
 * Turns the AI's raw answer for one invoice into a Reading, keeping only what the notes back up:
 *  - an issue needs a quote that is really in the notes, and an amount only when that figure is written in the quote;
 *  - a contact / response date must be the date of a real note;
 *  - payment information needs a real quote.
 */
export function groundReading(raw: unknown, notes: NoteRow[]): Reading {
  const text = notesText(notes);
  const noteDates = new Set(notes.map((n) => n.date).filter((d): d is string => !!d));
  const data = asRecord(raw);
  const out = emptyReading(false);

  const seen = new Set<IssueKind>();
  for (const item of Array.isArray(data.issues) ? data.issues : []) {
    const row = asRecord(item);
    const kind = row.kind as IssueKind;
    const quote = short(row.quote, 300);
    if (!ISSUE_KINDS.includes(kind) || !quoteIsInNotes(quote, text)) continue;
    // Slow payment is not a chargeback risk: that needs the notes to say dispute, deduction, refusal or the like.
    if (kind === 'chargeback_risk' && !RISK_WORDS.test(quote)) continue;
    const said = row.amount == null || row.amount === '' ? null : Number(row.amount);
    const backed = said != null && Number.isFinite(said) && said > 0 && moneyIn(quote).some((n) => Math.abs(n - said) < 0.005);
    const issue: ReadIssue = { kind, amount: backed ? cents(said as number) : null, text: short(row.text, 240), quote, date: dateOfQuote(quote, notes) };
    // One issue per kind: keep the one with an amount, then the first.
    const at = out.issues.findIndex((i) => i.kind === kind);
    if (at === -1) out.issues.push(issue);
    else if (out.issues[at].amount == null && issue.amount != null) out.issues[at] = issue;
    seen.add(kind);
  }

  const dates = (value: unknown) =>
    [...new Set((Array.isArray(value) ? value : []).map(String).filter((d) => isIsoDay(d) && noteDates.has(d)))].sort();
  out.contacts = dates(data.contacts);
  out.responses = dates(data.responses);
  const contactQuote = short(data.contactQuote, 300);
  out.contactQuote = quoteIsInNotes(contactQuote, text) ? contactQuote : '';

  const pay = asRecord(data.payment);
  const payQuote = short(pay.quote, 300);
  if (pay.info === true && quoteIsInNotes(payQuote, text)) {
    out.payment = { info: true, date: isIsoDay(pay.payDate) ? pay.payDate : null, quote: payQuote, noteDate: dateOfQuote(payQuote, notes) };
  }
  // A note that is just a date is the pay date, even when the AI did not pick it up.
  const bare = bareDatePayment(notes);
  if (bare && (!out.payment.info || (out.payment.noteDate ?? '') < (bare.noteDate ?? ''))) out.payment = { info: true, date: bare.date, quote: bare.quote, noteDate: bare.noteDate };
  out.summary = short(data.summary, 300);
  return out;
}

// ---------- the rules ----------

export interface Finding {
  invoiceKey: number;
  invoiceNo: string;
  broker: string;
  kind: FindingKind;
  severity: Severity;
  /** Estimated dollars: what the notes say, or (basis 'balance') the invoice balance as the most it could be. */
  amount: number | null;
  amountBasis: 'notes' | 'balance' | null;
  balance: number;
  days: number;
  text: string;
  quote: string;
}

/** Days the carrier has been contacted with no answer since: null when there is no unanswered contact. */
export function daysWithoutReply(reading: Reading | null, today: string): number | null {
  if (!reading || reading.contacts.length === 0) return null;
  const lastReply = reading.responses.length ? reading.responses[reading.responses.length - 1] : '';
  const waiting = reading.contacts.filter((d) => d > lastReply);
  if (waiting.length === 0) return null;
  return daysBetween(waiting[0], today);
}

const dollars = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;

/** Findings for one open invoice. `reading` is null when its notes were not read (too young, or could not be read). */
export function evaluateInvoice(inv: OpenInvoiceRow, reading: Reading | null, today: string): Finding[] {
  const base = { invoiceKey: inv.invoiceKey, invoiceNo: inv.invoiceNo, broker: inv.broker, balance: inv.balance, days: inv.days };
  const out: Finding[] = [];

  // A later note that says the debtor will pay (W/P, a pay date, a payment sent) settles an earlier claim, dispute or paperwork note.
  const settledOn = reading?.payment.info ? reading.payment.noteDate : null;
  for (const issue of reading?.issues ?? []) {
    if (settledOn && issue.date && settledOn >= issue.date && ['claim', 'chargeback_risk', 'paperwork'].includes(issue.kind)) continue;
    const money = issue.kind === 'claim' || issue.kind === 'chargeback' || issue.kind === 'chargeback_risk';
    const amount = money ? (issue.amount ?? inv.balance) : null;
    const severity: Severity =
      issue.kind === 'claim' || issue.kind === 'chargeback' || issue.kind === 'broker_risk'
        ? 'high'
        : inv.days > AE_INVOICE_DAYS
          ? 'high'
          : 'medium';
    out.push({
      ...base,
      kind: issue.kind,
      severity,
      amount,
      amountBasis: !money ? null : issue.amount != null ? 'notes' : 'balance',
      text: issue.text || KIND_LABEL[issue.kind],
      quote: issue.quote,
    });
  }

  // A/E assistance: the carrier was contacted for more than 2 weeks with no reply, or the invoice is over 60 days
  // old and the carrier has not answered at all.
  const waiting = daysWithoutReply(reading, today);
  if (waiting != null && waiting > AE_CONTACT_DAYS) {
    out.push({ ...base, kind: 'ae_assist', severity: inv.days > AE_INVOICE_DAYS ? 'high' : 'medium', amount: null, amountBasis: null, text: `Carrier contacted ${waiting} days ago, no reply`, quote: reading?.contactQuote ?? '' });
  } else if (inv.days > AE_INVOICE_DAYS && reading && reading.responses.length === 0) {
    out.push({
      ...base,
      kind: 'ae_assist',
      severity: 'high',
      amount: null,
      amountBasis: null,
      text: reading.noNotes ? `${inv.days} days old, no notes, no carrier response` : `${inv.days} days old, no carrier response`,
      quote: '',
    });
  }

  // Heading for the 80-day mark with no payment information.
  const paymentInfo = !unpaid(inv) || reading?.payment.info === true;
  if (inv.days >= NO_PAYMENT_FROM && !paymentInfo) {
    out.push({
      ...base,
      kind: 'no_payment',
      severity: inv.days >= CLOSE_AT - 5 ? 'high' : inv.days >= NEAR_80_FROM ? 'medium' : 'low',
      amount: inv.balance,
      amountBasis: 'balance',
      text: inv.days >= CLOSE_AT ? `${inv.days} days, past 80, no payment info` : `${inv.days} days, ${CLOSE_AT - inv.days} to 80, no payment info`,
      quote: '',
    });
  }
  return out;
}

const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** The list for "needs your action": most serious first, then the larger amount, then the older invoice. */
export function sortByUrgency<T extends { severity: Severity; amount?: number | null; est_amount?: number | null; balance: number; days: number }>(rows: T[]): T[] {
  const money = (r: T) => r.amount ?? r.est_amount ?? r.balance;
  return [...rows].sort((a, b) => RANK[a.severity] - RANK[b.severity] || money(b) - money(a) || b.days - a.days);
}

export const needsAction = <T extends { severity: Severity; kind: FindingKind }>(rows: T[]): T[] => rows.filter((r) => r.severity === 'high' || r.kind === 'ae_assist');

// ---------- keeping findings from one day to the next ----------

export interface StoredFinding extends Finding {
  accountId: number;
  status: 'open' | 'resolved';
  firstSeen: string;
  lastSeen: string;
  resolvedOn: string | null;
  resolveReason: 'paid_or_closed' | 'cleared' | null;
  peakDays: number;
  reopened: number;
}

const keyOf = (f: { invoiceKey: number; kind: FindingKind }) => `${f.invoiceKey}:${f.kind}`;

/**
 * Today's findings against what is already stored:
 *  - the same invoice + kind is the same finding: first seen stays, last seen moves to today, a resolved one that
 *    comes back is reopened (and counted);
 *  - a stored open finding that is gone resolves, but only when we can tell: the invoice is no longer open, or its
 *    notes were checked today (`checked`). An invoice whose notes could not be read keeps its findings as they were.
 */
export function mergeFindings(
  accountId: number,
  stored: StoredFinding[],
  current: Finding[],
  today: string,
  openKeys: Set<number>,
  checked: Set<number>
): StoredFinding[] {
  const byKey = new Map(stored.map((f) => [keyOf(f), f]));
  const out: StoredFinding[] = [];
  const now = new Set<string>();

  for (const f of current) {
    const key = keyOf(f);
    now.add(key);
    const old = byKey.get(key);
    if (!old) {
      out.push({ ...f, accountId, status: 'open', firstSeen: today, lastSeen: today, resolvedOn: null, resolveReason: null, peakDays: f.days, reopened: 0 });
    } else {
      out.push({
        ...f,
        accountId,
        status: 'open',
        firstSeen: old.firstSeen,
        lastSeen: today,
        resolvedOn: null,
        resolveReason: null,
        peakDays: Math.max(old.peakDays, f.days),
        reopened: old.reopened + (old.status === 'resolved' ? 1 : 0),
      });
    }
  }

  for (const old of stored) {
    if (old.status !== 'open' || now.has(keyOf(old))) continue;
    if (!openKeys.has(old.invoiceKey)) out.push({ ...old, status: 'resolved', resolvedOn: today, resolveReason: 'paid_or_closed' });
    else if (checked.has(old.invoiceKey)) out.push({ ...old, status: 'resolved', resolvedOn: today, resolveReason: 'cleared' });
  }
  return out;
}

// ---------- the day ----------

export interface DaySummary {
  openInvoices: number;
  openAmount: number;
  buckets: Buckets;
  findingsOpen: number;
  findingsHigh: number;
  byKind: Record<FindingKind, number>;
  /** Claims and chargebacks, estimated. */
  claimsAmount: number;
  /** Invoices that may be closed or charged back: past 80 days with no payment, chargeback risk, a broker at risk. */
  riskAmount: number;
  exposure: number;
  reserve: number | null;
  projectedReserve: number | null;
  negativeRisk: boolean | null;
}

const MONEY_FIRST: FindingKind[] = ['claim', 'chargeback'];

/** Money that could come out of the client's account. Each invoice counts once, at its most serious. */
export function exposureOf(
  findings: { invoiceKey: number; kind: FindingKind; amount: number | null; balance: number; days: number; broker?: string; quote?: string }[]
): { claims: number; risk: number } {
  const perInvoice = new Map<number, typeof findings>();
  for (const f of findings) perInvoice.set(f.invoiceKey, [...(perInvoice.get(f.invoiceKey) ?? []), f]);
  let claims = 0;
  let risk = 0;
  // The same note copied onto several invoices of one broker is one claim, counted once (at its biggest).
  const sameNote = new Map<string, number>();
  for (const list of perInvoice.values()) {
    const confirmed = list.filter((f) => MONEY_FIRST.includes(f.kind));
    if (confirmed.length) {
      const top = confirmed.reduce((a, b) => ((b.amount ?? b.balance) > (a.amount ?? a.balance) ? b : a));
      const amount = top.amount ?? top.balance;
      const note = top.quote ? `${brokerKey(top.broker ?? '')}|${normalizeText(top.quote)}` : '';
      if (note) sameNote.set(note, Math.max(sameNote.get(note) ?? 0, amount));
      else claims += amount;
      continue;
    }
    const risky = list
      .filter((f) => f.kind === 'chargeback_risk' || f.kind === 'broker_risk' || (f.kind === 'no_payment' && f.days >= CLOSE_AT))
      .map((f) => (f.kind === 'chargeback_risk' ? (f.amount ?? f.balance) : f.balance));
    if (risky.length) risk += Math.max(...risky);
  }
  for (const n of sameNote.values()) claims += n;
  return { claims: cents(claims), risk: cents(risk) };
}

/** What the page needs of a finding to group it. */
export interface Groupable {
  kind: FindingKind;
  severity: Severity;
  broker: string;
  est_amount: number | null;
  days: number;
  quote: string;
  invoice_no: string;
}

export interface FindingGroup<T extends Groupable> {
  kind: FindingKind;
  severity: Severity;
  broker: string;
  items: T[];
  /** Dollars: money findings with the same note at one broker count once. Null for kinds without money. */
  amount: number | null;
  /** The oldest invoice in the group. */
  days: number;
}

/** One line per kind per broker instead of one per invoice. */
export function groupFindings<T extends Groupable>(rows: T[]): FindingGroup<T>[] {
  const groups = new Map<string, FindingGroup<T>>();
  for (const r of rows) {
    const key = `${r.kind}|${brokerKey(r.broker)}`;
    const g = groups.get(key) ?? { kind: r.kind, severity: r.severity, broker: r.broker, items: [], amount: null, days: 0 };
    g.items.push(r);
    if (RANK[r.severity] < RANK[g.severity]) g.severity = r.severity;
    g.days = Math.max(g.days, r.days);
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    const seen = new Map<string, number>();
    let total = 0;
    let any = false;
    g.items.forEach((r, i) => {
      if (r.est_amount == null) return;
      any = true;
      const note = r.quote && (g.kind === 'claim' || g.kind === 'chargeback' || g.kind === 'chargeback_risk') ? normalizeText(r.quote) : `#${i}`;
      seen.set(note, Math.max(seen.get(note) ?? 0, r.est_amount));
    });
    for (const n of seen.values()) total += n;
    g.amount = any ? cents(total) : null;
    g.items.sort((a, b) => b.days - a.days);
  }
  return [...groups.values()].sort((a, b) => RANK[a.severity] - RANK[b.severity] || (b.amount ?? 0) - (a.amount ?? 0) || b.days - a.days);
}

export function summarizeDay(invoices: OpenInvoiceRow[], findings: Finding[], reserve: number | null): DaySummary {
  const buckets = agingBuckets(invoices);
  const byKind = Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<FindingKind, number>;
  for (const f of findings) byKind[f.kind] += 1;
  const { claims, risk } = exposureOf(findings);
  const exposure = cents(claims + risk);
  return {
    openInvoices: invoices.length,
    openAmount: cents(invoices.reduce((s, i) => s + i.balance, 0)),
    buckets,
    findingsOpen: findings.length,
    findingsHigh: findings.filter((f) => f.severity === 'high').length,
    byKind,
    claimsAmount: claims,
    riskAmount: risk,
    exposure,
    reserve,
    projectedReserve: reserve == null ? null : cents(reserve - exposure),
    negativeRisk: reserve == null ? null : reserve - exposure < 0,
  };
}

// ---------- what is remembered about brokers and clients ----------

export interface Flag {
  code: string;
  text: string;
  count: number;
  amount: number;
  since: string | null;
  last: string | null;
}

export interface BrokerProfile {
  brokerKey: string;
  broker: string;
  openInvoices: number;
  openAmount: number;
  oldestDays: number;
  noPaymentOpen: number;
  claimsTotal: number;
  claimsOpen: number;
  claimsOpenAmount: number;
  chargebacksTotal: number;
  paperworkTotal: number;
  aeTotal: number;
  firstFlagged: string | null;
  lastFlagged: string | null;
  flags: Flag[];
}

const minDay = (days: string[]) => (days.length ? days.reduce((a, b) => (a < b ? a : b)) : null);
const maxDay = (days: string[]) => (days.length ? days.reduce((a, b) => (a > b ? a : b)) : null);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A broker is delaying payment when it has two or more invoices over 60 days with no payment information, or any past 80. */
export const DELAY_INVOICES = 2;

/** What the findings say about each broker of one client (every finding ever kept, resolved or not, plus the open invoices now). */
export function rollupBrokers(findings: StoredFinding[], openInvoices: OpenInvoiceRow[]): BrokerProfile[] {
  const keys = new Map<string, string>();
  for (const f of findings) keys.set(brokerKey(f.broker), f.broker);
  for (const i of openInvoices) keys.set(brokerKey(i.broker), i.broker);
  const out: BrokerProfile[] = [];
  for (const [key, name] of keys) {
    if (!key) continue;
    const own = findings.filter((f) => brokerKey(f.broker) === key);
    const open = openInvoices.filter((i) => brokerKey(i.broker) === key);
    const ofKind = (kind: FindingKind) => own.filter((f) => f.kind === kind);
    const claims = ofKind('claim');
    const openClaims = claims.filter((f) => f.status === 'open');
    const noPay = ofKind('no_payment').filter((f) => f.status === 'open');
    const flags: Flag[] = [];
    const flag = (code: string, rows: StoredFinding[], text: string, amount = 0) =>
      flags.push({ code, text, count: rows.length, amount: cents(amount), since: minDay(rows.map((f) => f.firstSeen)), last: maxDay(rows.map((f) => f.lastSeen)) });

    if (noPay.length >= DELAY_INVOICES || noPay.some((f) => f.days >= CLOSE_AT)) {
      const oldest = Math.max(...noPay.map((f) => f.days));
      flag('delaying_payments', noPay, `Delaying payment: ${plural(noPay.length, 'invoice')} over 60 days, oldest ${oldest}`, noPay.reduce((s, f) => s + f.balance, 0));
    }
    if (claims.length) flag('has_claims', claims, `Claims: ${claims.length} in total, ${openClaims.length} open`, openClaims.reduce((s, f) => s + (f.amount ?? f.balance), 0));
    const charged = ofKind('chargeback');
    if (charged.length) flag('has_chargebacks', charged, `Chargebacks: ${charged.length}`, charged.reduce((s, f) => s + (f.amount ?? f.balance), 0));
    const paper = ofKind('paperwork');
    if (paper.length >= 2) flag('paperwork', paper, `Paperwork problems on ${paper.length} invoices`);
    const risk = ofKind('broker_risk').filter((f) => f.status === 'open');
    if (risk.length) flag('at_risk', risk, 'Broker may not pay (see notes)', risk.reduce((s, f) => s + f.balance, 0));

    const flagged = own.filter((f) => f.kind !== 'ae_assist');
    out.push({
      brokerKey: key,
      broker: name,
      openInvoices: open.length,
      openAmount: cents(open.reduce((s, i) => s + i.balance, 0)),
      oldestDays: open.reduce((m, i) => Math.max(m, i.days), 0),
      noPaymentOpen: noPay.length,
      claimsTotal: claims.length,
      claimsOpen: openClaims.length,
      claimsOpenAmount: cents(openClaims.reduce((s, f) => s + (f.amount ?? f.balance), 0)),
      chargebacksTotal: charged.length,
      paperworkTotal: paper.length,
      aeTotal: ofKind('ae_assist').length,
      firstFlagged: minDay(flagged.map((f) => f.firstSeen)),
      lastFlagged: maxDay(flagged.map((f) => f.lastSeen)),
      flags,
    });
  }
  return out.sort((a, b) => b.flags.length - a.flags.length || b.openAmount - a.openAmount);
}

export interface ClientProfile {
  invoicesSeen: number;
  claimsTotal: number;
  chargebacksTotal: number;
  paperworkTotal: number;
  paperworkAvgDays: number | null;
  paperworkMaxDays: number | null;
  over60Total: number;
  over80Total: number;
  aeTotal: number;
  flags: Flag[];
}

/** A client has "a lot of" paperwork problems from this many invoices. */
export const PAPERWORK_MANY = 3;

/** What the findings say about one client over time. `invoicesSeen` is every invoice the agent has looked at. */
export function rollupClient(findings: StoredFinding[], invoicesSeen: number): ClientProfile {
  const ofKind = (kind: FindingKind) => findings.filter((f) => f.kind === kind);
  const paper = ofKind('paperwork');
  const claims = ofKind('claim');
  const charged = ofKind('chargeback');
  const noPay = ofKind('no_payment');
  const over80 = noPay.filter((f) => f.peakDays >= CLOSE_AT);
  const flags: Flag[] = [];
  const flag = (code: string, rows: StoredFinding[], text: string, amount = 0) =>
    flags.push({ code, text, count: rows.length, amount: cents(amount), since: minDay(rows.map((f) => f.firstSeen)), last: maxDay(rows.map((f) => f.lastSeen)) });

  const peaks = paper.map((f) => f.peakDays);
  const avg = peaks.length ? Math.round(peaks.reduce((s, n) => s + n, 0) / peaks.length) : null;
  if (paper.length >= PAPERWORK_MANY) flag('paperwork_issues', paper, `Paperwork problems on ${paper.length} invoices, they ran ${avg} days on average`);
  if (claims.length) flag('claims', claims, `${plural(claims.length, 'claim')} on its invoices`, claims.reduce((s, f) => s + (f.amount ?? f.balance), 0));
  if (charged.length) flag('chargebacks', charged, `${plural(charged.length, 'chargeback')}`, charged.reduce((s, f) => s + (f.amount ?? f.balance), 0));
  if (over80.length) flag('invoices_over_80', over80, `${plural(over80.length, 'invoice')} went past 80 days with no payment info`);
  return {
    invoicesSeen,
    claimsTotal: claims.length,
    chargebacksTotal: charged.length,
    paperworkTotal: paper.length,
    paperworkAvgDays: avg,
    paperworkMaxDays: peaks.length ? Math.max(...peaks) : null,
    over60Total: new Set(noPay.map((f) => f.invoiceKey)).size,
    over80Total: new Set(over80.map((f) => f.invoiceKey)).size,
    aeTotal: ofKind('ae_assist').length,
    flags,
  };
}

/** A short fingerprint of an invoice's notes, so unchanged notes are not read twice. */
export function notesFingerprint(notes: NoteRow[]): string {
  let h = 5381;
  for (const ch of notes.map((n) => `${n.date}|${n.note}|${n.response}`).join('\n')) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return `${notes.length}:${h.toString(36)}`;
}

export { dollars as formatDollars };

// ---------- the client's daily summary (a few short lines) ----------

export interface Bullet {
  text: string;
  /** The kind of finding the line is about, for its icon (null for a general line). */
  kind: FindingKind | null;
}

export interface DailyNote {
  /** True when the AI wrote the lines; false when they were made from the numbers alone. */
  ai: boolean;
  bullets: Bullet[];
}

/** The facts the summary may talk about, one per line. The AI gets only this, and its numbers are checked against it. */
export function summaryFacts(day: DaySummary, findings: Finding[]): string {
  const lines = [
    `Open: ${dollars(day.openAmount)} on ${day.openInvoices} invoices`,
    `80 days or older: ${dollars(day.buckets.d80_plus.amount)} on ${day.buckets.d80_plus.n} invoices`,
    `61 to 79 days: ${dollars(day.buckets.d61_79.amount)} on ${day.buckets.d61_79.n} invoices`,
    `Claims and chargebacks: ${dollars(day.claimsAmount)}`,
    `Invoices that may be closed or charged back: ${dollars(day.riskAmount)}`,
  ];
  if (day.reserve != null) lines.push(`Reserve: ${dollars(day.reserve)}, left after the risk: ${dollars(day.projectedReserve ?? 0)}`);
  for (const f of sortByUrgency(findings.map((x) => ({ ...x, est_amount: x.amount }))).slice(0, 15)) {
    lines.push(`${KIND_LABEL[f.kind]} | ${f.broker} | invoice ${f.invoiceNo} | ${f.amount != null ? dollars(f.amount) : 'no amount'} | ${f.days} days | ${f.text}`);
  }
  return lines.join('\n');
}

const numbersIn = (text: string): string[] => (text.replace(/,/g, '').match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n)));

/** Keeps only the AI's lines whose numbers all appear in the facts (small counts up to 10 are free), at most 4 of them, each short. */
export function groundBullets(raw: unknown, facts: string): Bullet[] {
  const known = new Set(numbersIn(facts));
  const out: Bullet[] = [];
  for (const item of Array.isArray((raw as { bullets?: unknown })?.bullets) ? ((raw as { bullets: unknown[] }).bullets as unknown[]) : []) {
    const row = asRecord(item);
    const text = short(row.text, 140);
    if (!text) continue;
    if (!numbersIn(text).every((n) => known.has(n) || Number(n) <= 10)) continue;
    out.push({ text, kind: KINDS.includes(row.kind as FindingKind) ? (row.kind as FindingKind) : null });
    if (out.length === 4) break;
  }
  return out;
}

/** The summary made from the numbers alone: used when the AI is not available. */
export function plainBullets(day: DaySummary): Bullet[] {
  const out: Bullet[] = [];
  const n = day.byKind;
  if (n.claim + n.chargeback > 0) out.push({ text: `${plural(n.claim + n.chargeback, 'claim')} or chargebacks, ${dollars(day.claimsAmount)}`, kind: 'claim' });
  if (day.buckets.d80_plus.n > 0) out.push({ text: `${plural(day.buckets.d80_plus.n, 'invoice')} past 80 days, ${dollars(day.buckets.d80_plus.amount)}`, kind: 'no_payment' });
  if (n.ae_assist > 0) out.push({ text: `${plural(n.ae_assist, 'invoice')} need an account executive`, kind: 'ae_assist' });
  if (day.negativeRisk) out.push({ text: `Reserve could go negative: ${dollars(day.projectedReserve ?? 0)}`, kind: null });
  if (out.length === 0) out.push({ text: 'Nothing needs action today', kind: null });
  return out;
}
