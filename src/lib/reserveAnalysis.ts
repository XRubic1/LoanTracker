/**
 * Client reserve report: works out, from the portal's reserve ledger, when a client's reserve went negative and
 * which invoices pushed it there. Pure (no network), so the Client Reserves page, the edge function and the tests
 * all use the same rules.
 *
 * The portal's own Reserve Report page computes: opening balance = the first row's ReserveBalance, and every row's
 * ReserveAmount is added to it (a "Held" row marked DoubleHeld counts a second, opposite row). We do the same.
 */

export interface ReserveRow {
  /** YYYY-MM-DD, or '' when the portal sent none. */
  date: string;
  batchNo: number;
  activity: string;
  /** Invoice number the movement belongs to; '' for fees and adjustments. */
  invNo: string;
  invoiceKey: number;
  broker: string;
  /** Signed: minus takes money out of the client's reserve. */
  amount: number;
  /** What the portal calls the reserve balance on the row (only the first row's is used, as the opening). */
  portalBalance: number;
  description: string;
  checkNo: string;
  invoiceAmount: number;
  paidAmount: number;
}

export interface LedgerEntry extends ReserveRow {
  /** Reserve balance after this movement. */
  balance: number;
}

export interface Driver {
  /** invoiceKey when there is one, otherwise the description. */
  id: string;
  invNo: string;
  invoiceKey: number;
  broker: string;
  /** Total taken out of the reserve by this invoice during the episode (negative). */
  total: number;
  entries: LedgerEntry[];
}

export interface NegativeEpisode {
  /** First day the balance was below zero in this stretch. */
  startedOn: string;
  /** Day it came back to zero or above; null while still negative. */
  endedOn: string | null;
  lowest: number;
  lowestOn: string;
  /** The balance was already below zero when the 90-day window opened. */
  alreadyNegative: boolean;
}

export interface ReserveAnalysis {
  opening: number;
  closing: number;
  lowest: number;
  wentNegative: boolean;
  episode: NegativeEpisode | null;
  /** Invoices (and adjustments) that took the reserve down during the episode, biggest first. */
  drivers: Driver[];
  ledger: LedgerEntry[];
}

const money = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
export const cents = (n: number) => Math.round(n * 100) / 100;

/** The portal sends /Date(ms)/, ISO text or MM/DD/YYYY. */
export function portalDay(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const ms = /^\/Date\((-?\d+)/.exec(text);
  if (ms) return new Date(Number(ms[1])).toISOString().slice(0, 10);
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text);
  if (us) return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
  return '';
}

/** Turn the portal's reserve report rows into ledger rows, in the portal's order. */
export function parseReserveRows(raw: unknown): ReserveRow[] {
  if (!Array.isArray(raw)) return [];
  const rows: ReserveRow[] = [];
  for (const item of raw as Record<string, unknown>[]) {
    if (!item || typeof item !== 'object') continue;
    const row: ReserveRow = {
      date: portalDay(item.PaymentDate) || portalDay(item.BuyDate),
      batchNo: money(item.PaymentBatchNo),
      activity: String(item.ActivityType ?? item.TypeRec ?? '').trim(),
      invNo: String(item.InvNo ?? '').trim(),
      invoiceKey: money(item.InvoiceKey),
      broker: String(item.Name ?? '').trim(),
      amount: money(item.ReserveAmount),
      portalBalance: money(item.ReserveBalance),
      description: String(item.DescrCheck ?? item.CheckNoDesc ?? '').trim(),
      checkNo: String(item.PmtCheckNo ?? '').trim(),
      invoiceAmount: money(item.InvoiceAmt),
      paidAmount: money(item.PmtAmt),
    };
    rows.push(row);
    // The portal's page counts a second, opposite row for these.
    if (String(item.HeldHelp ?? '') === 'DoubleHeld' && row.activity === 'Held') {
      rows.push({ ...row, amount: -row.amount });
    }
  }
  return rows;
}

/**
 * Walk the ledger, find the latest stretch where the balance was below zero and list what took it down.
 * `opening` is the balance when the window opened; when omitted the first row's portal balance is used.
 */
export function analyzeReserve(rows: ReserveRow[], opening?: number): ReserveAnalysis {
  const start = cents(opening ?? rows[0]?.portalBalance ?? 0);
  let balance = start;
  const ledger: LedgerEntry[] = rows.map((row) => {
    balance = cents(balance + row.amount);
    return { ...row, balance };
  });
  const closing = ledger.length ? ledger[ledger.length - 1].balance : start;
  const lowest = ledger.reduce((low, e) => Math.min(low, e.balance), start);
  const wentNegative = start < 0 || ledger.some((e) => e.balance < 0);
  if (!wentNegative) return { opening: start, closing, lowest, wentNegative, episode: null, drivers: [], ledger };

  // The latest negative stretch: ends at the last entry below zero, begins after the entry before it that was not.
  let lastNeg = -1;
  for (let i = ledger.length - 1; i >= 0; i -= 1) {
    if (ledger[i].balance < 0) {
      lastNeg = i;
      break;
    }
  }
  const stillNegative = lastNeg === ledger.length - 1;
  let from = lastNeg;
  while (from >= 0 && ledger[from].balance < 0) from -= 1;
  // `from` is now the last entry that was not negative (or -1: negative since before the window).
  const alreadyNegative = from === -1 && start < 0;
  const stretch = lastNeg < 0 ? [] : ledger.slice(from + 1, lastNeg + 1);
  const lowestEntry = stretch.reduce<LedgerEntry | null>((low, e) => (!low || e.balance < low.balance ? e : low), null);

  // What counts: the run-down. It begins after the last money that came in before the balance went below zero
  // (a reserve of 320 that drops by 250 and then by 120 was taken down by both), and ends at the lowest point.
  const lowestIndex = lowestEntry ? ledger.indexOf(lowestEntry) : lastNeg;
  let runStart = from;
  while (runStart >= 0 && ledger[runStart].amount <= 0) runStart -= 1;
  const window = ledger.slice(runStart + 1, lowestIndex + 1).filter((e) => e.amount < 0 && !isBatchLevel(e));
  const byId = new Map<string, Driver>();
  for (const e of window) {
    const id = e.invoiceKey > 0 ? `k${e.invoiceKey}` : `d${e.description || e.activity}`;
    const driver = byId.get(id) ?? { id, invNo: e.invNo, invoiceKey: e.invoiceKey, broker: e.broker, total: 0, entries: [] };
    driver.total = cents(driver.total + e.amount);
    driver.entries.push(e);
    byId.set(id, driver);
  }
  const drivers = [...byId.values()].sort((a, b) => a.total - b.total);

  const firstNeg = stretch[0];
  const after = lastNeg + 1 < ledger.length ? ledger[lastNeg + 1] : null;
  return {
    opening: start,
    closing,
    lowest,
    wentNegative,
    episode: {
      startedOn: alreadyNegative ? '' : firstNeg?.date ?? '',
      endedOn: stillNegative ? null : after?.date ?? null,
      lowest: lowestEntry?.balance ?? lowest,
      lowestOn: lowestEntry?.date ?? '',
      alreadyNegative,
    },
    drivers,
    ledger,
  };
}

// --- Reading the notes ---

export type NoteCategory =
  | 'chargeback'
  | 'short_pay'
  | 'dispute'
  | 'paperwork'
  | 'duplicate'
  | 'fraud'
  | 'bankruptcy'
  | 'no_payment'
  | 'fee'
  | 'other'
  | 'no_notes';

export const NOTE_CATEGORY_LABEL: Record<NoteCategory, string> = {
  chargeback: 'Chargeback',
  short_pay: 'Short paid',
  dispute: 'Broker dispute',
  paperwork: 'Paperwork problem',
  duplicate: 'Duplicate invoice',
  fraud: 'Fraud / double brokering',
  bankruptcy: 'Broker closed or bankrupt',
  no_payment: 'Not paid by broker',
  fee: 'Fee / adjustment',
  other: 'Other',
  no_notes: 'No notes on the invoice',
};

/** Order matters: the first rule that matches wins, most specific first. */
const NOTE_RULES: { category: NoteCategory; pattern: RegExp }[] = [
  { category: 'fraud', pattern: /\b(fraud|double[\s-]?broker\w*|scam|stolen|hijack|spoof|fake)\b/i },
  { category: 'bankruptcy', pattern: /\b(bankrupt|chapter\s?(7|11)|out of business|closed down|ceased|insolven)/i },
  { category: 'duplicate', pattern: /\b(duplicate|dup\b|billed twice|paid twice|already (paid|billed))/i },
  { category: 'short_pay', pattern: /\b(short[\s-]?pa(y|id)|shorted|partial(ly)? pa(y|id)|quick ?pay|deduct|detention|lumper|claim)/i },
  { category: 'paperwork', pattern: /\b(pod|bol|proof of delivery|signed|missing (doc|pap)|no paperwork|rate ?con|original|illegible|late (paper|doc|submit))/i },
  { category: 'dispute', pattern: /\b(disput|refus|reject|denied|contest|will not pay|won'?t pay|not agree|cargo|damag|shortage|rate (is|was) (wrong|different)|wrong rate|rate difference)/i },
  { category: 'chargeback', pattern: /\b(charge[\s-]?back|c\/b|cb\b|recourse|bought back|buy[\s-]?back|reverse[sd]?)/i },
  { category: 'no_payment', pattern: /\b(not paid|unpaid|no payment|past due|slow pay|over ?90|aging|90\+|haven'?t paid|waiting (for )?(payment|pay))/i },
];

/** A plain keyword reading of the notes, used when the AI is not available. */
export function classifyNotes(texts: string[]): NoteCategory {
  const joined = texts.map((t) => t.trim()).filter(Boolean).join('\n');
  if (!joined) return 'no_notes';
  for (const rule of NOTE_RULES) if (rule.pattern.test(joined)) return rule.category;
  return 'other';
}

/** A plain-language reason for a movement that has no invoice (a fee or an adjustment). */
export function classifyEntryKind(entry: Pick<ReserveRow, 'activity' | 'description'>): NoteCategory {
  return /charge[\s-]?back|c\/b|recourse|reverse/i.test(`${entry.activity} ${entry.description}`) ? 'chargeback' : 'fee';
}

/** "$1,234.50" or "-$1,234.50". */
export function formatMoney(n: number): string {
  const text = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? '-' : ''}$${text}`;
}

/** How many invoices the report goes and reads the notes for. */
export const MAX_REPORT_INVOICES = 12;

// --- What the current balance is made of ---

export interface InvoiceHold {
  invNo: string;
  invoiceKey: number;
  broker: string;
  /** Reserve still held on this invoice (held less released). */
  net: number;
  invoiceAmount: number;
}

export interface Breakdown {
  closing: number;
  /** The last reserve release: when, how much went out, and what was left after it. */
  release: { date: string; released: number; balanceAfter: number } | null;
  /** The balance left after that release (the whole opening balance when there was no release in the history read). */
  carried: number;
  /** Invoices that made up the carried balance, biggest first. */
  carriedInvoices: InvoiceHold[];
  /** Part of the carried balance that no invoice in the history read explains (older than the history). */
  carriedUnattributed: number;
  /** Every movement after the release, in order. They add up to closing - carried. */
  since: LedgerEntry[];
}

const isRelease = (e: Pick<ReserveRow, 'amount' | 'activity' | 'description'>) =>
  e.amount < 0 && /releas/i.test(`${e.activity} ${e.description}`);

/** Split a ledger (with running balances) into the balance after the last release and what has happened since. */
export function buildBreakdown(ledger: LedgerEntry[]): Breakdown {
  const closing = ledger.length ? ledger[ledger.length - 1].balance : 0;
  let last = -1;
  for (let i = ledger.length - 1; i >= 0; i -= 1) {
    if (isRelease(ledger[i])) {
      last = i;
      break;
    }
  }
  const opening = ledger.length ? cents(ledger[0].balance - ledger[0].amount) : 0;
  if (last === -1) {
    return { closing, release: null, carried: opening, carriedInvoices: [], carriedUnattributed: opening, since: ledger.filter((e) => e.amount !== 0) };
  }
  const at = ledger[last];
  const released = cents(-ledger.filter((e, i) => i <= last && isRelease(e) && e.batchNo === at.batchNo && e.date === at.date).reduce((s, e) => s + e.amount, 0));
  const carried = at.balance;

  const byInvoice = new Map<number, InvoiceHold>();
  for (const e of ledger.slice(0, last + 1)) {
    if (e.invoiceKey <= 0) continue;
    const hold = byInvoice.get(e.invoiceKey) ?? { invNo: e.invNo, invoiceKey: e.invoiceKey, broker: e.broker, net: 0, invoiceAmount: e.invoiceAmount };
    hold.net = cents(hold.net + e.amount);
    byInvoice.set(e.invoiceKey, hold);
  }
  const carriedInvoices = [...byInvoice.values()].filter((h) => h.net > 0.005).sort((a, b) => b.net - a.net);
  const explained = carriedInvoices.reduce((s, h) => s + h.net, 0);
  return {
    closing,
    release: { date: at.date, released, balanceAfter: carried },
    carried,
    carriedInvoices,
    carriedUnattributed: cents(carried - explained),
    since: ledger.slice(last + 1).filter((e) => e.amount !== 0),
  };
}

// --- A readable summary of the movements since the release ---

/** Entries smaller than this are rolled into "N smaller entries" instead of listed one by one. */
export const NOTABLE_MIN = 50;
/** Most entries listed for one kind of movement. */
export const MAX_ITEMS_PER_GROUP = 12;

export type GroupKey = 'chargeback' | 'short_pay' | 'installment' | 'overpay' | 'payment' | 'other';

export const GROUP_LABEL: Record<GroupKey, string> = {
  chargeback: 'Chargebacks',
  short_pay: 'Short pays',
  installment: 'Installments paid to Tru Funding',
  overpay: 'Overpays',
  payment: 'Broker payments (reserve share)',
  other: 'Other',
};
const GROUP_ORDER: GroupKey[] = ['chargeback', 'short_pay', 'installment', 'overpay', 'payment', 'other'];

export interface SummaryItem {
  date: string;
  activity: string;
  description: string;
  invNo: string;
  loadNo: string;
  broker: string;
  amount: number;
}

export interface SummaryGroup {
  key: GroupKey;
  label: string;
  count: number;
  total: number;
  /** The biggest entries (by size), listed one by one. */
  items: SummaryItem[];
  /** The rest, rolled up. */
  restCount: number;
  restTotal: number;
}

export interface BatchDay {
  date: string;
  /** Reserve held on the purchases funded that day. */
  held: number;
  /** Reserve applied against the same funding. */
  applied: number;
  net: number;
}

export interface SinceSummary {
  total: number;
  groups: SummaryGroup[];
  batches: BatchDay[];
}

/** Held / Pmt lines that belong to a funding batch rather than to an invoice (their invoice number is 0). */
export const isBatchLevel = (e: Pick<ReserveRow, 'invoiceKey' | 'invNo' | 'activity'>): boolean =>
  e.invoiceKey <= 0 && (!e.invNo || e.invNo === '0') && /^(held|pmt)$/i.test(e.activity.trim());

function groupOf(e: ReserveRow): GroupKey {
  if (/tru\s*funding/i.test(e.broker)) return 'installment';
  const a = e.activity.trim().toUpperCase();
  if (a === 'C/B') return 'chargeback';
  if (a === 'S/P') return 'short_pay';
  if (a === 'O/P') return 'overpay';
  if (a === 'PMT') return 'payment';
  return 'other';
}

/** Group what happened since the release by kind, list the big entries and roll the small ones up. */
export function summarizeSince(since: ReserveRow[]): SinceSummary {
  const days = new Map<string, BatchDay>();
  const groups = new Map<GroupKey, ReserveRow[]>();
  let total = 0;
  for (const e of since) {
    total = cents(total + e.amount);
    if (isBatchLevel(e)) {
      const day = days.get(e.date) ?? { date: e.date, held: 0, applied: 0, net: 0 };
      if (/^held$/i.test(e.activity.trim())) day.held = cents(day.held + e.amount);
      else day.applied = cents(day.applied + e.amount);
      day.net = cents(day.net + e.amount);
      days.set(e.date, day);
      continue;
    }
    const key = groupOf(e);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const out: SummaryGroup[] = [];
  for (const key of GROUP_ORDER) {
    const list = groups.get(key);
    if (!list?.length) continue;
    const sorted = [...list].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
    const listed = sorted.filter((e) => Math.abs(e.amount) >= NOTABLE_MIN).slice(0, MAX_ITEMS_PER_GROUP);
    const rest = sorted.filter((e) => !listed.includes(e));
    out.push({
      key,
      label: GROUP_LABEL[key],
      count: list.length,
      total: cents(list.reduce((s, e) => s + e.amount, 0)),
      items: listed
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((e) => ({ date: e.date, activity: e.activity, description: e.description, invNo: e.invNo, loadNo: '', broker: e.broker, amount: e.amount })),
      restCount: rest.length,
      restTotal: cents(rest.reduce((s, e) => s + e.amount, 0)),
    });
  }
  return { total, groups: out, batches: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)) };
}
