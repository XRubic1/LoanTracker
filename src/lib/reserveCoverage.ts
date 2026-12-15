/**
 * Old or new negative reserve: how much of what a client is negative today was already there when their reserve
 * entry was set up, and how much appeared afterwards. Pure (no network).
 *
 * The rule: money coming in for an invoice first cancels what that same invoice added; the rest pays off the oldest
 * negative. Money going out below zero is new.
 * Balances alone cannot tell the two apart, so this walks the portal's own reserve lines from the day of the entry.
 */
import type { Reserve } from '@/types';

const cents = (n: number) => Math.round(n * 100) / 100;
/** How far below zero a balance is. */
const debt = (balance: number) => Math.max(0, cents(-balance));

export interface CoverageLine {
  /** YYYY-MM-DD, or '' when the portal sent none. */
  date: string;
  /** Signed: minus takes money out of the client's reserve. */
  amount: number;
  invNo: string;
  invoiceKey: number;
  broker: string;
  activity: string;
  description: string;
}

/** What the portal's reserve history says since the day the reserve entry was set up. */
export interface ReserveLedger {
  /** Balance at the end of that day. */
  start: number;
  /** Every movement after it, in the portal's order. */
  lines: CoverageLine[];
  /** The lines added up. */
  closing: number;
  /** The portal's own current figure; null when it could not be read. */
  portalReserve: number | null;
}

export interface NewPiece {
  date: string;
  invoiceKey: number;
  invNo: string;
  broker: string;
  activity: string;
  /** What is still unpaid of it. */
  amount: number;
}

export interface NegativeSplit {
  /** How negative the client was on the day of the entry. */
  startNegative: number;
  /** Still unpaid from that. */
  old: number;
  /** Still unpaid from what appeared afterwards. */
  added: number;
  pieces: NewPiece[];
}

// Funding-day lines (reserve held and applied when a batch is bought) carry no invoice and only mean something together.
const isBatchLine = (l: CoverageLine) => l.invoiceKey <= 0 && (!l.invNo || l.invNo === '0') && /^(held|pmt)$/i.test(l.activity.trim());

/** One movement per invoice (or funding batch) per day, so a charge and its reversal do not count as new. */
function netByDay(lines: CoverageLine[]): CoverageLine[] {
  const merged = new Map<string, { at: number; line: CoverageLine }>();
  let day = '';
  lines.forEach((l, i) => {
    day = l.date || day;
    const what = isBatchLine(l) ? 'batch' : l.invoiceKey > 0 ? `k${l.invoiceKey}` : `n${i}`;
    const key = `${day}|${what}`;
    const before = merged.get(key);
    merged.set(key, { at: i, line: { ...l, date: day, amount: cents((before?.line.amount ?? 0) + l.amount) } });
  });
  return [...merged.values()].sort((a, b) => a.at - b.at).map((m) => m.line);
}

export function splitNegative(start: number, lines: CoverageLine[]): NegativeSplit {
  let balance = cents(start);
  let old = debt(balance);
  const pieces: NewPiece[] = [];
  for (const l of netByDay(lines)) {
    const before = debt(balance);
    balance = cents(balance + l.amount);
    const change = cents(debt(balance) - before);
    if (change > 0) {
      pieces.push({ date: l.date, invoiceKey: l.invoiceKey, invNo: l.invNo, broker: l.broker, activity: l.activity || l.description, amount: change });
    } else if (change < 0) {
      let paid = -change;
      // Money back on an invoice that added to the negative takes that back first.
      for (const p of l.invoiceKey > 0 ? pieces.filter((x) => x.invoiceKey === l.invoiceKey) : []) {
        const take = Math.min(p.amount, paid);
        p.amount = cents(p.amount - take);
        paid = cents(paid - take);
        if (p.amount <= 0) pieces.splice(pieces.indexOf(p), 1);
      }
      const fromOld = Math.min(old, paid);
      old = cents(old - fromOld);
      paid = cents(paid - fromOld);
      while (paid > 0 && pieces.length) {
        const take = Math.min(pieces[0].amount, paid);
        pieces[0].amount = cents(pieces[0].amount - take);
        paid = cents(paid - take);
        if (pieces[0].amount <= 0) pieces.shift();
      }
    }
  }
  return { startNegative: debt(start), old, added: cents(pieces.reduce((s, p) => s + p.amount, 0)), pieces };
}

export interface Accounted {
  /** What the client's running reserve entries were set up for. */
  amount: number;
  /** Of that, deducted so far. */
  deducted: number;
  entries: number;
  /** Day the newest of them was set up (New York, YYYY-MM-DD). */
  since: string;
}

const etDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(iso));

/** All of one client's running entries together: a negative is covered by any of them. Null when there is none. */
export function accountedFor(reserves: Reserve[]): Accounted | null {
  const open = reserves.filter((r) => r.paidCount < r.installments);
  if (open.length === 0) return null;
  const days = open.map((r) => (r.createdAt ? etDay(r.createdAt) : r.date)).sort();
  return {
    amount: cents(open.reduce((s, r) => s + r.amount, 0)),
    deducted: cents(open.reduce((s, r) => s + (r.amount * r.paidCount) / r.installments, 0)),
    entries: open.length,
    since: days[days.length - 1],
  };
}

export interface Coverage {
  /** How negative the client is now (0 when the reserve is at or above zero). */
  negative: number;
  /** Null when there are no reserve lines, or they do not add up to the portal's balance. */
  split: NegativeSplit | null;
  /** Part of today's negative that was already there and is inside the accounted amount. Null without a split. */
  covered: number | null;
  /** Part that no reserve entry accounts for: new, or older and above the accounted amount. Null without a split. */
  uncovered: number | null;
  /** Without a split: today's negative less the accounted amount (may mix old and new). */
  difference: number;
  /** The history was read but does not agree with the portal, so it is not used. */
  mismatch: boolean;
}

export function coverage(accounted: number, current: number, ledger: ReserveLedger | null): Coverage {
  const mismatch = ledger != null && ledger.portalReserve != null && Math.abs(ledger.portalReserve - ledger.closing) >= 0.01;
  // The live figure read with the history is newer than the saved daily one.
  const negative = debt(ledger ? (ledger.portalReserve ?? ledger.closing) : current);
  const split = ledger && !mismatch ? splitNegative(ledger.start, ledger.lines) : null;
  const covered = split ? Math.min(split.old, accounted) : null;
  return {
    negative,
    split,
    covered,
    uncovered: covered == null ? null : cents(negative - covered),
    difference: cents(negative - accounted),
    mismatch,
  };
}
