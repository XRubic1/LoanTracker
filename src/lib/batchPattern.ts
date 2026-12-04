/**
 * Which weekday each client submits batches, and the total A/R across all clients day by day.
 * Pure: takes the rows the client-analysis function sends; no network, no DOM.
 */
export interface BatchRow {
  account_id: number;
  /** YYYY-MM-DD */
  post_date: string;
  amount: number;
  invoice_count: number;
}

export interface Account {
  id: number;
  label: string;
}

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const FULL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DAY_MS = 24 * 60 * 60 * 1000;
/** How far back the pattern looks. */
export const PATTERN_WEEKS = 26;
/** A day counts as "usual" only when at least this share of batches fall on it. */
export const STEADY_SHARE = 60;
/** A weekday is one the client sends on when it holds at least this share of its batches. */
const SEND_DAY_SHARE = 20;
/** A client with at least this share on every weekday is simply sending every weekday. */
const EVERY_DAY_SHARE = 10;

/** 0 = Monday … 6 = Sunday. */
export const weekdayIndex = (isoDay: string): number => (new Date(isoDay + 'T00:00:00Z').getUTCDay() + 6) % 7;

const mondayOf = (isoDay: string): string => {
  const ms = Date.parse(isoDay + 'T00:00:00Z');
  return new Date(ms - weekdayIndex(isoDay) * DAY_MS).toISOString().slice(0, 10);
};
const md = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}`;

export interface Pattern {
  total: number;
  /** Batches per weekday, Monday first. */
  counts: number[];
  /** Dollars per weekday, Monday first. */
  amounts: number[];
  /** The weekday with the most batches (null when there are none). */
  usual: { index: number; name: string; share: number } | null;
  steady: boolean;
  /** The weekdays it sends on, Monday first (empty with no batches). */
  sendDays: number[];
  /** Those days in words: "Every weekday", "Tue", "Mon, Thu". */
  daysLabel: string;
  /** Batches per week over the weeks looked at. */
  perWeek: number;
  last: string | null;
  /** One plain sentence. */
  sentence: string;
}

/** The batches of one client in the last PATTERN_WEEKS weeks, as a weekday pattern. */
export function clientPattern(rows: BatchRow[], today: string): Pattern {
  const from = new Date(Date.parse(today + 'T00:00:00Z') - PATTERN_WEEKS * 7 * DAY_MS).toISOString().slice(0, 10);
  const mine = rows.filter((r) => r.post_date >= from && r.post_date <= today);
  const counts = new Array<number>(7).fill(0);
  const amounts = new Array<number>(7).fill(0);
  for (const r of mine) {
    const i = weekdayIndex(r.post_date);
    counts[i] += 1;
    amounts[i] += r.amount;
  }
  const total = mine.length;
  const best = counts.reduce((a, c, i) => (c > counts[a] ? i : a), 0);
  const usual = total === 0 ? null : { index: best, name: FULL[best], share: Math.round((counts[best] / total) * 100) };
  const first = mine.reduce((m, r) => (r.post_date < m ? r.post_date : m), today);
  // A client that only started recently is measured over the weeks it has been submitting.
  const weeks = Math.max(1, Math.min(PATTERN_WEEKS, Math.ceil((Date.parse(today + 'T00:00:00Z') - Date.parse(first + 'T00:00:00Z')) / (7 * DAY_MS)) || 1));
  const perWeek = total === 0 ? 0 : Math.round((total / weeks) * 10) / 10;
  const last = mine.reduce<string | null>((m, r) => (m == null || r.post_date > m ? r.post_date : m), null);
  const steady = usual != null && usual.share >= STEADY_SHARE;
  const share = (i: number) => (total === 0 ? 0 : (counts[i] / total) * 100);
  let sendDays = counts.map((_, i) => i).filter((i) => share(i) >= SEND_DAY_SHARE);
  const everyWeekday = total > 0 && [0, 1, 2, 3, 4].every((i) => share(i) >= EVERY_DAY_SHARE);
  if (sendDays.length === 0 && usual) sendDays = [usual.index];
  const daysLabel = total === 0 ? 'No batches' : everyWeekday || sendDays.filter((i) => i < 5).length >= 4 ? 'Every weekday' : sendDays.map((i) => WEEKDAYS[i]).join(', ');
  const sentence =
    usual == null
      ? 'No batches found in the last 6 months.'
      : `Sends batches: ${daysLabel === 'Every weekday' ? 'every weekday' : daysLabel} (${total} batches in 6 months, about ${perWeek} a week). Last batch ${md(last as string)}.`;
  return { total, counts, amounts, usual, steady, sendDays, daysLabel, perWeek, last, sentence };
}

/** Batches per week (weeks start Monday), oldest first, for the last `weeks` weeks including this one. */
export function weeklyBatchCounts(rows: BatchRow[], today: string, weeks = 12): { label: string; value: number }[] {
  const thisWeek = mondayOf(today);
  const starts = Array.from({ length: weeks }, (_, i) =>
    new Date(Date.parse(thisWeek + 'T00:00:00Z') - (weeks - 1 - i) * 7 * DAY_MS).toISOString().slice(0, 10)
  );
  const counts = new Map(starts.map((s) => [s, 0]));
  for (const r of rows) {
    const key = mondayOf(r.post_date);
    if (counts.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return starts.map((s) => ({ label: md(s), value: counts.get(s) ?? 0 }));
}

export interface WeekAmounts {
  /** Monday of the week (YYYY-MM-DD). */
  start: string;
  /** Dollars of batches per weekday, Monday first. */
  amounts: number[];
  total: number;
  count: number;
}

export interface DayDollars {
  /** Newest week first. */
  weeks: WeekAmounts[];
  /** Dollars per weekday over all the weeks, Monday first. */
  totals: number[];
  total: number;
  count: number;
  avgPerWeek: number;
  /** The weekday with the most dollars (null when nothing was sent). */
  bestDay: string | null;
}

/** What one client's batches came to on each weekday of each of the last `weeks` weeks (this week included). */
export function dayDollars(rows: BatchRow[], today: string, weeks = 12): DayDollars {
  const thisWeek = mondayOf(today);
  const list: WeekAmounts[] = Array.from({ length: weeks }, (_, i) => ({
    start: new Date(Date.parse(thisWeek + 'T00:00:00Z') - i * 7 * DAY_MS).toISOString().slice(0, 10),
    amounts: new Array<number>(7).fill(0),
    total: 0,
    count: 0,
  }));
  const byStart = new Map(list.map((w) => [w.start, w]));
  for (const r of rows) {
    if (r.post_date > today) continue;
    const week = byStart.get(mondayOf(r.post_date));
    if (!week) continue;
    week.amounts[weekdayIndex(r.post_date)] += r.amount;
    week.total += r.amount;
    week.count += 1;
  }
  const totals = new Array<number>(7).fill(0);
  for (const w of list) w.amounts.forEach((a, i) => (totals[i] += a));
  const total = list.reduce((sum, w) => sum + w.total, 0);
  const best = totals.reduce((a, t, i) => (t > totals[a] ? i : a), 0);
  return {
    weeks: list,
    totals,
    total,
    count: list.reduce((sum, w) => sum + w.count, 0),
    avgPerWeek: total / weeks,
    bestDay: total > 0 ? FULL[best] : null,
  };
}

export interface ClientDays extends Pattern {
  id: number;
  label: string;
}

export interface BatchDaysOverview {
  clients: ClientDays[];
  /** Batches per weekday across every client, Monday first. */
  totals: number[];
  /** Clients grouped by the days they send on ("Every weekday", "Tue", "Mon, Thu"), biggest group first. */
  groups: { label: string; clients: string[] }[];
  /** Clients with no batches in the last 6 months. */
  noBatches: string[];
  weekly: { label: string; value: number }[];
}

export function batchDaysOverview(accounts: Account[], rows: BatchRow[], today: string): BatchDaysOverview {
  const byAccount = new Map<number, BatchRow[]>();
  for (const r of rows) byAccount.set(r.account_id, [...(byAccount.get(r.account_id) ?? []), r]);
  const clients: ClientDays[] = accounts
    .map((a) => ({ id: a.id, label: a.label, ...clientPattern(byAccount.get(a.id) ?? [], today) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const totals = new Array<number>(7).fill(0);
  for (const c of clients) c.counts.forEach((n, i) => (totals[i] += n));
  const grouped = new Map<string, string[]>();
  for (const c of clients) if (c.total > 0) grouped.set(c.daysLabel, [...(grouped.get(c.daysLabel) ?? []), c.label]);
  const groups = [...grouped.entries()]
    .map(([label, names]) => ({ label, clients: names }))
    .sort((a, b) => b.clients.length - a.clients.length || a.label.localeCompare(b.label));
  // The client list reads best with the biggest groups first.
  const rank = new Map(groups.map((g, i) => [g.label, i]));
  clients.sort((a, b) => (rank.get(a.daysLabel) ?? 99) - (rank.get(b.daysLabel) ?? 99) || a.label.localeCompare(b.label));
  return {
    clients,
    totals,
    groups,
    noBatches: clients.filter((c) => c.total === 0).map((c) => c.label),
    weekly: weeklyBatchCounts(rows, today),
  };
}

export interface ArDay {
  account_id: number;
  day: string;
  ar_balance: number;
}

export interface TotalArDay {
  day: string;
  total: number;
  clients: number;
  /** Change since the day before, and since 7 days before (null when that day is not there). */
  dayChange: number | null;
  weekChange: number | null;
}

/**
 * Total A/R of all clients for each day. A day where far fewer clients have a figure than usual (a gap in the
 * history) is left out, so it does not look like a drop.
 */
export function dailyTotalAr(rows: ArDay[]): TotalArDay[] {
  const byDay = new Map<string, { total: number; clients: number }>();
  for (const r of rows) {
    const d = byDay.get(r.day) ?? { total: 0, clients: 0 };
    d.total += r.ar_balance;
    d.clients += 1;
    byDay.set(r.day, d);
  }
  const most = Math.max(0, ...[...byDay.values()].map((d) => d.clients));
  const days = [...byDay.entries()]
    .filter(([, d]) => d.clients >= most * 0.6)
    .sort((a, b) => a[0].localeCompare(b[0]));
  const total = new Map(days.map(([day, d]) => [day, d.total]));
  return days.map(([day, d]) => {
    const ms = Date.parse(day + 'T00:00:00Z');
    const before = total.get(new Date(ms - DAY_MS).toISOString().slice(0, 10));
    const weekAgo = total.get(new Date(ms - 7 * DAY_MS).toISOString().slice(0, 10));
    return {
      day,
      total: Math.round(d.total * 100) / 100,
      clients: d.clients,
      dayChange: before == null ? null : Math.round((d.total - before) * 100) / 100,
      weekChange: weekAgo == null ? null : Math.round((d.total - weekAgo) * 100) / 100,
    };
  });
}
