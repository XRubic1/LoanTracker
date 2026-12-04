/**
 * Dashboard watch list: clients whose A/R is falling, whose batch submissions changed, whose insurance is being
 * cancelled or who had a fatal accident, each with a short note and what they owe us (loan or fuel).
 * Pure: takes the rows the app already has.
 */
import { overviewRow, type OverviewDay, type OverviewMonth } from './clientAnalysis';
import type { BatchRow } from './batchPattern';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A/R down this much (percent) in 30 days counts as falling off. */
export const FALLING_30_PERCENT = 15;
/** ... or this much over 90 days. */
export const FALLING_90_PERCENT = 25;
/** Balances under this are too small to matter. */
const MIN_BALANCE = 5000;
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
  /** A/R change in the last 30 days, in dollars. */
  amount30: number | null;
  arFalling: boolean;
  batch: BatchChange;
  insurance: Flag | null;
  accident: Flag | null;
  /** The A/R note (null when A/R is not falling) and a few words for the list: "−16%". */
  arNote: string | null;
  arShort: string | null;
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

/** What a fall in A/R is worth: bigger falls count more. */
function arScore(percent30: number | null, percent90: number | null, other: boolean): number {
  if (percent30 != null && percent30 <= -50) return 60;
  if (percent30 != null && percent30 <= -30) return 45;
  if (percent30 != null && percent30 <= -FALLING_30_PERCENT) return 30;
  if (percent90 != null && percent90 <= -FALLING_90_PERCENT) return 25;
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
    const c30 = r.change30;
    const c90 = r.change90;
    const before30 = c30 && r.balance != null ? r.balance - c30.amount : null;
    const before90 = c90 && r.balance != null ? r.balance - c90.amount : null;
    const fall30 = c30?.percent != null && c30.percent <= -FALLING_30_PERCENT && (before30 ?? 0) >= MIN_BALANCE;
    const fall90 = c90?.percent != null && c90.percent <= -FALLING_90_PERCENT && (before90 ?? 0) >= MIN_BALANCE;
    const limitReason = r.review.find((x) => /credit limit/.test(x)) ?? null;
    const otherReasons = r.review.filter((x) => x !== limitReason);
    const limitPercent = limitReason ? /(\d+)% of it/.exec(limitReason)?.[1] : null;
    const arFalling = fall30 || fall90 || otherReasons.length > 0;
    const batch = batchChange(
      input.batches.filter((b) => b.account_id === account.id),
      input.today
    );
    const insurance = input.insurance?.get(key) ?? null;
    const accident = input.accidents?.get(key) ?? null;
    if (!arFalling && !limitReason && !batch.kind && !insurance && !accident) continue;

    let arNote: string | null = null;
    if (fall30 && c30?.percent != null) arNote = `A/R down ${Math.abs(c30.percent).toFixed(0)}% in 30 days (${money(c30.amount)} less)`;
    else if (fall90 && c90?.percent != null) arNote = `A/R down ${Math.abs(c90.percent).toFixed(0)}% in 90 days`;
    else if (otherReasons.length > 0) arNote = otherReasons[0].replace(/\.$/, '');
    const arShort =
      fall30 && c30?.percent != null
        ? `−${Math.abs(c30.percent).toFixed(0)}%`
        : fall90 && c90?.percent != null
          ? `−${Math.abs(c90.percent).toFixed(0)}% (90d)`
          : arNote
            ? 'Review'
            : null;
    const limitNote = limitReason ? limitReason.replace(/\.$/, '') : null;
    const limitShort = limitPercent ? `${limitPercent}% of limit` : null;
    const batchShort =
      batch.kind === 'quiet' ? `None ${batch.daysSince}d` : batch.kind === 'slowed' ? `${batch.last14} vs ${Math.round(batch.usual)}` : null;
    const notes = [accident?.note, insurance?.note, arNote, limitNote, batch.note].filter((n): n is string => Boolean(n));

    const flagWeight = (f: Flag | null) => (f ? (f.weight ?? (f.urgent ? 100 : 50)) : 0);
    const limitUsed = limitPercent ? Number(limitPercent) : 0;
    const owesUs = (input.owed.get(key)?.loan ?? 0) + (input.owed.get(key)?.fuel ?? 0) > 0;
    const exposure = (r.balance ?? 0) >= 1_000_000 ? 15 : (r.balance ?? 0) >= 250_000 ? 10 : 0;
    const score =
      flagWeight(accident) +
      flagWeight(insurance) +
      arScore(c30?.percent ?? null, c90?.percent ?? null, otherReasons.length > 0) +
      (limitReason ? (limitUsed > 100 ? 70 : 35) : 0) +
      batchScore(batch) +
      (owesUs ? 15 : 0) +
      exposure;
    rows.push({
      id: account.id,
      label: account.label,
      balance: r.balance,
      amount30: c30?.amount ?? null,
      arFalling,
      batch,
      insurance,
      accident,
      arNote,
      arShort,
      limitNote,
      limitShort,
      batchShort,
      notes,
      owes: input.owed.get(key) ?? { loan: 0, fuel: 0 },
      signals: Number(arFalling) + Number(limitReason != null) + Number(batch.kind != null) + Number(insurance != null) + Number(accident != null),
      score,
      level: score >= URGENT_SCORE ? 'urgent' : score >= HIGH_SCORE ? 'high' : 'watch',
    });
  }
  // Most serious first; ties go to the bigger A/R loss.
  return rows.sort((a, b) => b.score - a.score || (a.amount30 ?? 0) - (b.amount30 ?? 0) || a.label.localeCompare(b.label));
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
