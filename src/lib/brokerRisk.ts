/**
 * Broker credit risk from how the broker has paid our clients over the last 12 months: per-broker figures built from the
 * monthly rows, when the delays started, and a 0 to 100 score from rules whose thresholds and points can be changed.
 * Pure (no network).
 */

/** One broker and one invoice month, as the database sums it. */
export interface BrokerMonthRow {
  broker_key: string;
  broker_name: string;
  /** YYYY-MM-DD, first of the month the invoices are dated in. */
  month: string;
  billed_count: number;
  billed_amount: number;
  paid_count: number;
  paid_amount: number;
  days_sum: number;
  /** Paid invoices with both dates, the ones days_sum is over. */
  days_count: number;
  /** Paid more than 45 days after the invoice date. */
  late_count: number;
  open_count: number;
  open_amount: number;
  /** Still open and older than 45 days. */
  open45_count: number;
  open45_amount: number;
  clients: number;
}

export interface MonthStat {
  month: string;
  billed: number;
  billedAmount: number;
  paid: number;
  avgDays: number | null;
  /** Paid late or still unpaid after 45 days, of the invoices billed that month (percent). */
  slowShare: number;
  open: number;
  over45: number;
}

export interface BrokerStats {
  key: string;
  name: string;
  /** How many of our clients billed this broker. */
  clients: number;
  billed: { count: number; amount: number };
  paid: { count: number; amount: number };
  /** Average days from invoice date to payment, over the paid invoices that have both dates. */
  avgDays: number | null;
  paidWithDates: number;
  /** Paid late or still unpaid after 45 days, of everything billed (percent). */
  slowShare: number;
  open: { count: number; amount: number };
  over45: { count: number; amount: number };
  months: MonthStat[];
  /** Slow share of the last three full months and of the months before them (percent), when there are enough invoices. */
  recentSlow: number | null;
  earlierSlow: number | null;
  /** The first month the broker turned slow after paying on time before; 'always' when it never paid well. */
  delayStart: string | 'always' | null;
}

const SLOW_MONTH = 25;
const round1 = (n: number) => Math.round(n * 10) / 10;

export function buildBrokers(rows: BrokerMonthRow[], today: string): BrokerStats[] {
  const byBroker = new Map<string, BrokerMonthRow[]>();
  for (const r of rows) byBroker.set(r.broker_key, [...(byBroker.get(r.broker_key) ?? []), r]);
  const thisMonth = `${today.slice(0, 7)}-01`;
  return [...byBroker.entries()].map(([key, list]) => {
    const sorted = [...list].sort((a, b) => a.month.localeCompare(b.month));
    const months: MonthStat[] = sorted.map((r) => ({
      month: r.month.slice(0, 10),
      billed: r.billed_count,
      billedAmount: Number(r.billed_amount),
      paid: r.paid_count,
      avgDays: r.days_count > 0 ? round1(Number(r.days_sum) / r.days_count) : null,
      slowShare: r.billed_count > 0 ? round1(((r.late_count + r.open45_count) / r.billed_count) * 100) : 0,
      open: r.open_count,
      over45: r.open45_count,
    }));
    const sum = (f: (r: BrokerMonthRow) => number) => sorted.reduce((t, r) => t + Number(f(r)), 0);
    const billedCount = sum((r) => r.billed_count);
    const daysCount = sum((r) => r.days_count);
    const slowCount = sum((r) => r.late_count + r.open45_count);

    // The three full months before this one against everything before them.
    const full = months.filter((m) => m.month < thisMonth);
    const recent = full.slice(-3);
    const earlier = full.slice(0, -3);
    const share = (ms: MonthStat[]) => {
      const billed = ms.reduce((t, m) => t + m.billed, 0);
      const slow = ms.reduce((t, m) => t + (m.slowShare / 100) * m.billed, 0);
      return billed >= 3 ? round1((slow / billed) * 100) : null;
    };

    let delayStart: BrokerStats['delayStart'] = null;
    const firstSlow = full.find((m) => m.billed >= 2 && m.slowShare >= SLOW_MONTH);
    if (firstSlow) {
      const before = full.filter((m) => m.month < firstSlow.month && m.billed >= 2);
      delayStart = before.some((m) => m.slowShare < SLOW_MONTH) ? firstSlow.month : 'always';
    }

    return {
      key,
      name: sorted[sorted.length - 1].broker_name,
      clients: Math.max(...sorted.map((r) => r.clients)),
      billed: { count: billedCount, amount: sum((r) => r.billed_amount) },
      paid: { count: sum((r) => r.paid_count), amount: sum((r) => r.paid_amount) },
      avgDays: daysCount > 0 ? round1(sum((r) => r.days_sum) / daysCount) : null,
      paidWithDates: daysCount,
      slowShare: billedCount > 0 ? round1((slowCount / billedCount) * 100) : 0,
      open: { count: sum((r) => r.open_count), amount: sum((r) => r.open_amount) },
      over45: { count: sum((r) => r.open45_count), amount: sum((r) => r.open45_amount) },
      months,
      recentSlow: share(recent),
      earlierSlow: share(earlier),
      delayStart,
    };
  });
}

// --- The score ---

export interface RiskRule {
  id: 'slowAvg' | 'midAvg' | 'slowShare' | 'over45' | 'worsening' | 'thin' | 'fast' | 'manyClients';
  label: string;
  /** What the threshold counts. */
  unit: string;
  threshold: number;
  /** Added to the score (the rules that lower the risk are subtracted). */
  points: number;
  /** True for rules that take points off. */
  lowers?: boolean;
  enabled: boolean;
}

export const DEFAULT_RULES: RiskRule[] = [
  { id: 'slowAvg', label: 'Averages more than', unit: 'days to pay', threshold: 45, points: 30, enabled: true },
  { id: 'midAvg', label: 'Averages more than', unit: 'days to pay', threshold: 35, points: 10, enabled: true },
  { id: 'slowShare', label: 'Paid late or still unpaid after 45 days, more than', unit: '% of invoices', threshold: 20, points: 20, enabled: true },
  { id: 'over45', label: 'Owes us over 45 days old, more than', unit: '$', threshold: 10000, points: 10, enabled: true },
  { id: 'worsening', label: 'Slow share grew in the last 3 months by more than', unit: 'points', threshold: 15, points: 15, enabled: true },
  { id: 'thin', label: 'Fewer paid invoices than', unit: 'invoices (thin history)', threshold: 5, points: 5, enabled: true },
  { id: 'fast', label: 'Pays within', unit: 'days on average with under 5% slow', threshold: 30, points: 15, lowers: true, enabled: true },
  { id: 'manyClients', label: 'Billed by at least', unit: 'of our clients', threshold: 3, points: 5, lowers: true, enabled: true },
];

export interface BrokerRisk {
  score: number;
  level: 'low' | 'medium' | 'high';
  reasons: string[];
}

export const LEVELS = { high: 60, medium: 30 };

export function scoreBroker(b: BrokerStats, rules: RiskRule[] = DEFAULT_RULES): BrokerRisk {
  const reasons: string[] = [];
  let score = 0;
  const apply = (rule: RiskRule, why: string) => {
    const pts = rule.lowers ? -rule.points : rule.points;
    score += pts;
    reasons.push(`${pts > 0 ? '+' : ''}${pts} ${why}`);
  };
  const on = (id: RiskRule['id']) => rules.find((r) => r.id === id && r.enabled);
  const slowAvg = on('slowAvg');
  const midAvg = on('midAvg');
  if (b.avgDays != null) {
    if (slowAvg && b.avgDays > slowAvg.threshold) apply(slowAvg, `averages ${b.avgDays} days to pay`);
    else if (midAvg && b.avgDays > midAvg.threshold) apply(midAvg, `averages ${b.avgDays} days to pay`);
  }
  const slowShare = on('slowShare');
  if (slowShare && b.billed.count >= 3 && b.slowShare > slowShare.threshold) apply(slowShare, `${b.slowShare}% of invoices paid late or still unpaid after 45 days`);
  const over45 = on('over45');
  if (over45 && b.over45.amount > over45.threshold) apply(over45, `owes $${Math.round(b.over45.amount).toLocaleString('en-US')} older than 45 days`);
  const worsening = on('worsening');
  if (worsening && b.recentSlow != null && b.earlierSlow != null && b.recentSlow - b.earlierSlow > worsening.threshold) apply(worsening, `slowing down: ${b.earlierSlow}% slow before, ${b.recentSlow}% in the last 3 months`);
  const thin = on('thin');
  if (thin && b.paidWithDates < thin.threshold) apply(thin, `only ${b.paidWithDates} paid invoice${b.paidWithDates === 1 ? '' : 's'} with a payment date`);
  const fast = on('fast');
  if (fast && b.avgDays != null && b.paidWithDates >= 5 && b.avgDays <= fast.threshold && b.slowShare < 5) apply(fast, `pays in ${b.avgDays} days with almost none slow`);
  const many = on('manyClients');
  if (many && b.clients >= many.threshold) apply(many, `billed by ${b.clients} of our clients`);
  score = Math.max(0, Math.min(100, score));
  return { score, level: score >= LEVELS.high ? 'high' : score >= LEVELS.medium ? 'medium' : 'low', reasons };
}
