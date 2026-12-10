/**
 * Dashboard watch list: clients whose sales are falling (dollars in their batches; A/R is not used because it also
 * drops when invoices are paid), whose batch submissions changed, whose insurance is being
 * cancelled or who had a fatal accident, each with a short note and what they owe us (loan or fuel).
 * Pure: takes the rows the app already has.
 */
import { overviewRow, type OverviewDay, type OverviewMonth } from './clientAnalysis';
import type { BatchRow } from './batchPattern';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Sales (batch dollars) in the last 30 days down this much (percent) on the usual 30 days counts as falling off. */
export const SALES_FALLING_PERCENT = 30;
/** A usual 30 days under this many dollars is too small to judge. */
const MIN_USUAL_SALES = 10000;
/** The usual pace is the 60 days before the last 30, so the client needs history that far back. */
const SALES_HISTORY_DAYS = 90;
/** Batches in the last 14 days at or below this share of the usual pace count as slowed down. */
const SLOWED_SHARE = 0.5;
/** A client must usually send at least this many batches per 14 days to judge a slowdown. */
const MIN_USUAL = 2;
/** No batch for this many days is flagged when the client usually sends often. */
const QUIET_DAYS = 7;

export interface BatchChange {
  last14: number;
  /** Batches per 14 days over the 8 weeks before. */
  usual: number;
  daysSince: number | null;
  kind: 'slowed' | 'quiet' | null;
  note: string | null;
}

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS);

/** The last two weeks of batches against the client's usual pace over the 8 weeks before. */
export function batchChange(rows: BatchRow[], today: string): BatchChange {
  const recentFrom = new Date(Date.parse(today + 'T00:00:00Z') - 14 * DAY_MS).toISOString().slice(0, 10);
  const usualFrom = new Date(Date.parse(today + 'T00:00:00Z') - 70 * DAY_MS).toISOString().slice(0, 10);
  const last14 = rows.filter((r) => r.post_date > recentFrom && r.post_date <= today).length;
  const before = rows.filter((r) => r.post_date > usualFrom && r.post_date <= recentFrom).length;
  const usual = Math.round((before / 4) * 10) / 10; // 56 days = 4 periods of 14
  const latest = rows.reduce<string | null>((m, r) => (r.post_date <= today && (m == null || r.post_date > m) ? r.post_date : m), null);
  const daysSince = latest ? daysBetween(latest, today) : null;
  if (usual >= MIN_USUAL && daysSince != null && daysSince >= QUIET_DAYS) {
    return { last14, usual, daysSince, kind: 'quiet', note: `No batch for ${daysSince} days (usually ${Math.round(usual)} every 2 weeks)` };
  }
  if (usual >= MIN_USUAL && last14 <= usual * SLOWED_SHARE) {
    return { last14, usual, daysSince, kind: 'slowed', note: `Batches slowed: ${last14} in 2 weeks (usually ${Math.round(usual)})` };
  }
  return { last14, usual, daysSince, kind: null, note: null };
}

export interface SalesChange {
  /** Dollars sent in batches over the last 30 days, and per 30 days over the 60 days before. */
  last30: number;
  usual: number;
  percent: number | null;
  /** last30 - usual (negative when sales fell). */
  amount: number;
  falling: boolean;
}

/** Sales as the dollars in the client's batches: the last 30 days against the 60 days before (per 30 days). */
export function salesChange(rows: BatchRow[], today: string): SalesChange {
  const from = (n: number) => new Date(Date.parse(today + 'T00:00:00Z') - n * DAY_MS).toISOString().slice(0, 10);
  const recentFrom = from(30);
  const usualFrom = from(90);
  const done = rows.filter((r) => r.post_date <= today);
  const last30 = done.filter((r) => r.post_date > recentFrom).reduce((s, r) => s + r.amount, 0);
  const usual = done.filter((r) => r.post_date > usualFrom && r.post_date <= recentFrom).reduce((s, r) => s + r.amount, 0) / 2;
  const first = done.reduce<string | null>((m, r) => (m == null || r.post_date < m ? r.post_date : m), null);
  const enough = first != null && first <= from(SALES_HISTORY_DAYS) && usual >= MIN_USUAL_SALES;
  const percent = enough ? ((last30 - usual) / usual) * 100 : null;
  return { last30, usual, percent, amount: enough ? last30 - usual : 0, falling: percent != null && percent <= -SALES_FALLING_PERCENT };
}

/** Compare names without caring about case, punctuation or LLC/INC. */
export function nameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(llc|inc|incorporated|corp|corporation|co|company|ltd)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '');
}

export interface Owed {
  /** Money still owed on active loans / on open fuel and AAA payments. */
  loan: number;
  fuel: number;
}

/** Insurance and accident facts for a client, worked out by the caller (keyed by nameKey). */
export interface Flag {
  /** The full sentence (shown on hover). */
  note: string;
  /** A few words for the list: "Cancelled 3d ago". */
  short?: string;
  /** Needs attention today (a fresh fatal accident, insurance already cancelled). */
  urgent?: boolean;
  /** How serious it is (0-100); the list is sorted by the total. Defaults to 100 when urgent, else 50. */
  weight?: number;
}

export interface WatchRow {
  id: number;
  label: string;
  balance: number | null;
  /** Sales (batch dollars) in the last 30 days against the usual 30 days: dollars change, negative when it fell. */
  salesLoss: number;
  salesFalling: boolean;
  /** Sales change in percent over the usual 30 days (null when there is not enough history), and whether it is a real fall. */
  salesPercent: number | null;
  salesDown: boolean;
  batch: BatchChange;
  insurance: Flag | null;
  accident: Flag | null;
  /** The sales note (null when sales are not falling) and a few words for the list: "Sales −16%". */
  salesNote: string | null;
  salesShort: string | null;
  /** Credit limit warning: full sentence and a few words ("107% of limit"). */
  limitNote: string | null;
  limitShort: string | null;
  /** A few words for the batch problem: "None 14d", "1 vs 3". */
  batchShort: string | null;
  /** Short facts in plain words, most important first. */
  notes: string[];
  owes: Owed;
  /** How many of the signals (A/R, credit limit, batches, insurance, accident) are showing. */
  signals: number;
  /** How serious it all is: higher is worse. The list is sorted by this. */
  score: number;
  level: 'urgent' | 'high' | 'watch';
}

export const URGENT_SCORE = 100;
export const HIGH_SCORE = 60;

/** What a fall in sales is worth: bigger falls count more. */
function salesScore(percent: number | null, falling: boolean, other: boolean): number {
  if (falling && percent != null) return percent <= -60 ? 60 : percent <= -45 ? 45 : 30;
  return other ? 30 : 0;
}

/** What a batch change is worth: nothing for a long time counts most. */
function batchScore(b: BatchChange): number {
  if (b.kind === 'quiet') return (b.daysSince ?? 0) >= 14 ? 40 : 30;
  return b.kind === 'slowed' ? 20 : 0;
}

const money = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString('en-US')}`;

export function buildWatchList(input: {
  accounts: { id: number; label: string }[];
  daily: OverviewDay[];
  months: OverviewMonth[];
  batches: BatchRow[];
  /** Money owed by client name (loans and fuel), already worked out by the caller. */
  owed: Map<string, Owed>;
  insurance?: Map<string, Flag>;
  accidents?: Map<string, Flag>;
  today: string;
}): WatchRow[] {
  const rows: WatchRow[] = [];
  for (const account of input.accounts) {
    const key = nameKey(account.label);
    const r = overviewRow(account, input.daily, input.months, input.today);
    const accountBatches = input.batches.filter((b) => b.account_id === account.id);
    const sales = salesChange(accountBatches, input.today);
    const limitReason = r.review.find((x) => /credit limit/.test(x)) ?? null;
    const otherReasons = r.review.filter((x) => x !== limitReason);
    const limitPercent = limitReason ? /(\d+)% of it/.exec(limitReason)?.[1] : null;
    const salesFalling = sales.falling || otherReasons.length > 0;
    const batch = batchChange(accountBatches, input.today);
    const insurance = input.insurance?.get(key) ?? null;
    const accident = input.accidents?.get(key) ?? null;
    if (!salesFalling && !limitReason && !batch.kind && !insurance && !accident) continue;

    let salesNote: string | null = null;
    if (sales.falling && sales.percent != null) {
      salesNote = `Sales down ${Math.abs(sales.percent).toFixed(0)}%: ${money(sales.last30)} in the last 30 days, usually ${money(sales.usual)}`;
    } else if (otherReasons.length > 0) salesNote = otherReasons[0].replace(/\.$/, '');
    const salesShort =
      sales.falling && sales.percent != null ? `Sales −${Math.abs(sales.percent).toFixed(0)}%` : salesNote ? 'Review' : null;
    const limitNote = limitReason ? limitReason.replace(/\.$/, '') : null;
    const limitShort = limitPercent ? `${limitPercent}% of limit` : null;
    const batchShort =
      batch.kind === 'quiet' ? `None ${batch.daysSince}d` : batch.kind === 'slowed' ? `${batch.last14} vs ${Math.round(batch.usual)}` : null;
    const notes = [accident?.note, insurance?.note, salesNote, limitNote, batch.note].filter((n): n is string => Boolean(n));

    const flagWeight = (f: Flag | null) => (f ? (f.weight ?? (f.urgent ? 100 : 50)) : 0);
    const limitUsed = limitPercent ? Number(limitPercent) : 0;
    const owesUs = (input.owed.get(key)?.loan ?? 0) + (input.owed.get(key)?.fuel ?? 0) > 0;
    const exposure = (r.balance ?? 0) >= 1_000_000 ? 15 : (r.balance ?? 0) >= 250_000 ? 10 : 0;
    const score =
      flagWeight(accident) +
      flagWeight(insurance) +
      salesScore(sales.percent, sales.falling, otherReasons.length > 0) +
      (limitReason ? (limitUsed > 100 ? 70 : 35) : 0) +
      batchScore(batch) +
      (owesUs ? 15 : 0) +
      exposure;
    rows.push({
      id: account.id,
      label: account.label,
      balance: r.balance,
      salesLoss: sales.amount,
      salesFalling,
      salesPercent: sales.percent,
      salesDown: sales.falling,
      batch,
      insurance,
      accident,
      salesNote,
      salesShort,
      limitNote,
      limitShort,
      batchShort,
      notes,
      owes: input.owed.get(key) ?? { loan: 0, fuel: 0 },
      signals: Number(salesFalling) + Number(limitReason != null) + Number(batch.kind != null) + Number(insurance != null) + Number(accident != null),
      score,
      level: score >= URGENT_SCORE ? 'urgent' : score >= HIGH_SCORE ? 'high' : 'watch',
    });
  }
  // Most serious first; ties go to the bigger loss of sales.
  return rows.sort((a, b) => b.score - a.score || a.salesLoss - b.salesLoss || a.label.localeCompare(b.label));
}

/** What each client still owes on loans and on open fuel / AAA payments, keyed by nameKey. */
export function owedByClient(
  loans: { client: string; hidden: boolean; paidCount: number; totalInstallments: number; remaining: number }[],
  dues: { client: string; remaining: number }[]
): Map<string, Owed> {
  const out = new Map<string, Owed>();
  const get = (name: string) => {
    const key = nameKey(name);
    const cur = out.get(key) ?? { loan: 0, fuel: 0 };
    out.set(key, cur);
    return cur;
  };
  for (const l of loans) if (!l.hidden && l.paidCount < l.totalInstallments) get(l.client).loan += l.remaining;
  for (const d of dues) if (d.remaining > 0) get(d.client).fuel += d.remaining;
  return out;
}
