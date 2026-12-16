/**
 * Broker risk score, 0 to 100, higher = better payer = lower risk. Deterministic and pure: it reads database figures
 * only (never the AI). Every parameter gives its own 0-100 score by straight-line interpolation between a "best" and a
 * "worst" threshold; the final score is the weighted average of the ENABLED parameters that have data. A parameter
 * without data is left out and reported as missing (never counted as perfect), and when too little of the weight has
 * data the broker gets no score at all.
 *
 * Weights, thresholds, classifications and which parameters are on all live in the saved configuration (the defaults
 * below only seed it), so nothing about scoring is fixed in the logic.
 */

export const PARAM_KEYS = ['bucket_46_60', 'bucket_61_90', 'bucket_90_plus', 'payment_performance', 'claims_disputes', 'recent_trend', 'aging_total', 'aging_count', 'aging_severity', 'avg_days'] as const;
export type ParamKey = (typeof PARAM_KEYS)[number];

export interface ParamSpec {
  label: string;
  description: string;
  thresholds: { key: string; label: string; unit: string }[];
}

const bucketThresholds = [
  { key: 'ratioBest', label: 'Best (full marks) up to', unit: '% of purchased volume' },
  { key: 'ratioWorst', label: 'Worst (zero) from', unit: '% of purchased volume' },
  { key: 'amountBest', label: 'No purchase history: full marks up to', unit: '$ outstanding' },
  { key: 'amountWorst', label: 'No purchase history: zero from', unit: '$ outstanding' },
];

/** What each parameter measures and which thresholds it takes. The numbers themselves are in the configuration. */
export const PARAM_CATALOG: Record<ParamKey, ParamSpec> = {
  bucket_46_60: { label: 'Invoices 46 to 60 days', description: 'Open balance purchased 46 to 60 days ago. Scored on its share of what was purchased from this broker, so big and small brokers are judged alike. The dollar limits are used only when the purchased volume is unknown.', thresholds: bucketThresholds },
  bucket_61_90: { label: 'Invoices 61 to 90 days', description: 'Open balance purchased 61 to 90 days ago. Counted only here, not in the other age groups.', thresholds: bucketThresholds },
  bucket_90_plus: { label: 'Invoices over 90 days', description: 'Open balance purchased more than 90 days ago. Counted only here.', thresholds: bucketThresholds },
  payment_performance: {
    label: 'Historical payment performance',
    description: 'Of the invoices we can judge (paid, or still open past the limit), the share that was paid within the limit counted from the purchase date.',
    thresholds: [
      { key: 'withinDays', label: 'Paid within', unit: 'days' },
      { key: 'best', label: 'Best (full marks) from', unit: '% paid in time' },
      { key: 'worst', label: 'Worst (zero) at', unit: '% paid in time' },
      { key: 'minSample', label: 'Needs at least', unit: 'judged invoices' },
    ],
  },
  claims_disputes: {
    label: 'Claims and disputes',
    description: 'Open aging invoices that carry a claim or dispute category, as a share of the broker’s purchased invoices.',
    thresholds: [
      { key: 'best', label: 'Best (full marks) up to', unit: '% of invoices' },
      { key: 'worst', label: 'Worst (zero) from', unit: '% of invoices' },
    ],
  },
  recent_trend: {
    label: 'Recent payment trend',
    description: 'How the share of slow invoices (paid late, or open past the limit) changed between the older and the recent invoices. Only getting worse costs points.',
    thresholds: [
      { key: 'recentDays', label: 'Recent = purchased in the last', unit: 'days' },
      { key: 'earlierDays', label: 'Earlier = purchased up to', unit: 'days ago' },
      { key: 'withinDays', label: 'Slow = later than', unit: 'days' },
      { key: 'best', label: 'Best (full marks) up to', unit: 'points worse' },
      { key: 'worst', label: 'Worst (zero) from', unit: 'points worse' },
      { key: 'minSample', label: 'Needs at least', unit: 'judged invoices in each period' },
    ],
  },
  aging_total: {
    label: 'Total aging balance',
    description: 'Everything open past 45 days, in dollars. Overlaps with the age groups: use it instead of them, not with them.',
    thresholds: [
      { key: 'best', label: 'Best (full marks) up to', unit: '$' },
      { key: 'worst', label: 'Worst (zero) from', unit: '$' },
    ],
  },
  aging_count: {
    label: 'Number of overdue invoices',
    description: 'How many invoices are open past 45 days. Overlaps with the age groups.',
    thresholds: [
      { key: 'best', label: 'Best (full marks) up to', unit: 'invoices' },
      { key: 'worst', label: 'Worst (zero) from', unit: 'invoices' },
    ],
  },
  aging_severity: {
    label: 'Aging severity',
    description: 'The balance-weighted average age of the open aging invoices. Overlaps with the age groups.',
    thresholds: [
      { key: 'best', label: 'Best (full marks) up to', unit: 'days' },
      { key: 'worst', label: 'Worst (zero) from', unit: 'days' },
    ],
  },
  avg_days: {
    label: 'Average payment time',
    description: 'Average days from purchase to payment over the invoices that were actually paid.',
    thresholds: [
      { key: 'best', label: 'Best (full marks) up to', unit: 'days' },
      { key: 'worst', label: 'Worst (zero) from', unit: 'days' },
      { key: 'minSample', label: 'Needs at least', unit: 'paid invoices' },
    ],
  },
};

export interface ParamConfig {
  enabled: boolean;
  /** Percent. The weights of the enabled parameters must add up to 100. */
  weight: number;
  thresholds: Record<string, number>;
}

export interface Classification {
  key: string;
  label: string;
  /** The lowest score that gets this classification. */
  min: number;
}

export interface RiskConfig {
  params: Record<ParamKey, ParamConfig>;
  classifications: Classification[];
  /** Share (percent) of the enabled weight that must have data, or the broker gets no score. */
  minCoverage: number;
  /** Purchased volume is counted over this many days. */
  volumeWindowDays: number;
  /** Categories (by name) that count as a claim or dispute. */
  claimCategories: string[];
}

const bucket = (ratioWorst: number, amountWorst: number, weight: number): ParamConfig => ({ enabled: true, weight, thresholds: { ratioBest: 0, ratioWorst, amountBest: 0, amountWorst } });

export const DEFAULT_CONFIG: RiskConfig = {
  params: {
    bucket_46_60: bucket(15, 40000, 25),
    bucket_61_90: bucket(8, 25000, 20),
    bucket_90_plus: bucket(3, 10000, 20),
    payment_performance: { enabled: true, weight: 20, thresholds: { withinDays: 45, best: 90, worst: 50, minSample: 5 } },
    claims_disputes: { enabled: true, weight: 10, thresholds: { best: 0, worst: 5 } },
    recent_trend: { enabled: true, weight: 5, thresholds: { recentDays: 90, earlierDays: 270, withinDays: 45, best: 0, worst: 25, minSample: 3 } },
    aging_total: { enabled: false, weight: 0, thresholds: { best: 0, worst: 75000 } },
    aging_count: { enabled: false, weight: 0, thresholds: { best: 0, worst: 20 } },
    aging_severity: { enabled: false, weight: 0, thresholds: { best: 46, worst: 120 } },
    avg_days: { enabled: false, weight: 0, thresholds: { best: 30, worst: 60, minSample: 5 } },
  },
  classifications: [
    { key: 'low', label: 'Low Risk', min: 80 },
    { key: 'moderate', label: 'Moderate Risk', min: 60 },
    { key: 'elevated', label: 'Elevated Risk', min: 40 },
    { key: 'high', label: 'High Risk', min: 0 },
  ],
  minCoverage: 60,
  volumeWindowDays: 365,
  claimCategories: ['Claim', 'Dispute'],
};

/** Why a configuration cannot be saved; empty when it is fine. */
export function validateConfig(c: RiskConfig): string[] {
  const errors: string[] = [];
  let weightSum = 0;
  let enabled = 0;
  for (const key of PARAM_KEYS) {
    const p = c.params?.[key];
    if (!p) {
      errors.push(`Missing parameter ${key}.`);
      continue;
    }
    if (!Number.isFinite(p.weight) || p.weight < 0 || p.weight > 100) errors.push(`${PARAM_CATALOG[key].label}: the weight must be between 0 and 100.`);
    for (const t of PARAM_CATALOG[key].thresholds) {
      const v = p.thresholds?.[t.key];
      if (!Number.isFinite(v) || (v as number) < 0) errors.push(`${PARAM_CATALOG[key].label}: "${t.label}" must be a number of 0 or more.`);
    }
    const t = p.thresholds ?? {};
    for (const [best, worst] of [['ratioBest', 'ratioWorst'], ['amountBest', 'amountWorst'], ['best', 'worst']] as const) {
      if (best in t && worst in t && t[best] === t[worst]) errors.push(`${PARAM_CATALOG[key].label}: the best and worst values must differ.`);
    }
    if (p.enabled) {
      enabled += 1;
      weightSum += Number(p.weight) || 0;
    }
  }
  if (enabled === 0) errors.push('Turn on at least one parameter.');
  else if (Math.abs(weightSum - 100) > 0.01) errors.push(`The weights of the enabled parameters add up to ${Math.round(weightSum * 100) / 100}%, they must add up to 100%.`);
  const cl = c.classifications ?? [];
  if (cl.length < 2) errors.push('Give at least two classifications.');
  cl.forEach((x, i) => {
    if (!x.label?.trim()) errors.push('Every classification needs a name.');
    if (!Number.isFinite(x.min) || x.min < 0 || x.min > 100) errors.push(`${x.label || 'Classification'}: the minimum score must be between 0 and 100.`);
    if (i > 0 && x.min >= cl[i - 1].min) errors.push('Classification minimums must go down from the best to the worst.');
  });
  if (cl.length && cl[cl.length - 1].min !== 0) errors.push('The lowest classification must start at 0.');
  if (!Number.isFinite(c.minCoverage) || c.minCoverage < 0 || c.minCoverage > 100) errors.push('Minimum data coverage must be between 0 and 100.');
  if (!Number.isFinite(c.volumeWindowDays) || c.volumeWindowDays < 30 || c.volumeWindowDays > 730) errors.push('The volume window must be between 30 and 730 days.');
  return errors;
}

// ---- inputs ----

export interface HistoryInvoice {
  amount: number;
  balance: number;
  /** YYYY-MM-DD, the portal's batch posting date */
  purchaseDate: string;
  paidDate: string | null;
}

export interface AgingInvoice {
  balance: number;
  purchaseDate: string;
  categoryNames: string[];
}

export interface BrokerInputs {
  brokerKey: string;
  brokerName: string;
  history: HistoryInvoice[];
  aging: AgingInvoice[];
}

// ---- results ----

export interface ParamResult {
  key: ParamKey;
  label: string;
  weight: number;
  /** The share of the final score this parameter carries after parameters without data are left out (percent). */
  effectiveWeight: number;
  /** 0-100, null when there was no data. */
  score: number | null;
  /** Plain words: what was measured. */
  detail: string;
  /** Points this parameter adds to the final score. */
  contribution: number | null;
  missing: string | null;
}

export interface BrokerScore {
  brokerKey: string;
  brokerName: string;
  score: number | null;
  classification: { key: string; label: string } | null;
  /** Percent of the enabled weight that had data. */
  coverage: number;
  parameters: ParamResult[];
  exposure: { agingBalance: number; agingCount: number; volume: number; volumeCount: number };
  note: string | null;
}

const DAY = 86_400_000;
const days = (from: string, to: string) => Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / DAY);
const r1 = (n: number) => Math.round(n * 10) / 10;
const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** 100 at `best`, 0 at `worst`, straight line between (works whichever of the two is larger). */
export function interpolate(value: number, best: number, worst: number): number {
  if (best === worst) return value === best ? 100 : 0;
  const t = (value - worst) / (best - worst);
  return Math.max(0, Math.min(100, t * 100));
}

export function classify(score: number, classifications: Classification[]): { key: string; label: string } {
  const sorted = [...classifications].sort((a, b) => b.min - a.min);
  const hit = sorted.find((c) => score >= c.min) ?? sorted[sorted.length - 1];
  return { key: hit.key, label: hit.label };
}

interface Eval {
  score: number | null;
  detail: string;
  missing?: string;
}

export function scoreBroker(b: BrokerInputs, config: RiskConfig, today: string): BrokerScore {
  const ageOf = (d: string) => days(d, today);
  const windowStart = config.volumeWindowDays;
  const inWindow = b.history.filter((h) => h.purchaseDate && ageOf(h.purchaseDate) >= 0 && ageOf(h.purchaseDate) <= windowStart);
  const volume = inWindow.reduce((t, h) => t + h.amount, 0);
  const volumeCount = inWindow.length;

  // Each aging invoice sits in exactly one age group, so no invoice is counted twice.
  const aging = b.aging.map((a) => ({ ...a, age: ageOf(a.purchaseDate) })).filter((a) => a.balance > 0);
  const inGroup = (lo: number, hi: number) => aging.filter((a) => a.age >= lo && a.age <= hi);
  const sum = (xs: { balance: number }[]) => xs.reduce((t, x) => t + x.balance, 0);
  const agingBalance = sum(aging);

  // With no purchase history and nothing open we know nothing about this broker: "nothing overdue" is then not evidence of good payment.
  const unknownBroker = volumeCount === 0 && aging.length === 0;
  const NO_HISTORY = 'No purchase history on record, so “nothing overdue” proves nothing';
  const bucketEval = (p: ParamConfig, group: typeof aging, label: string): Eval => {
    if (unknownBroker) return { score: null, detail: "", missing: NO_HISTORY };
    const amount = sum(group);
    const t = p.thresholds;
    const amountScore = interpolate(amount, t.amountBest, t.amountWorst);
    if (volume > 0) {
      const pct = (amount / volume) * 100;
      // Against the broker's own size only: a few thousand dollars late is nothing for a broker we buy millions from.
      // The dollar limits are used just when there is no purchased volume to compare with.
      return { score: interpolate(pct, t.ratioBest, t.ratioWorst), detail: `${group.length} invoice${group.length === 1 ? '' : 's'}, ${money(amount)} ${label} = ${r1(pct)}% of ${money(volume)} purchased` };
    }
    return { score: amountScore, detail: `${group.length} invoice${group.length === 1 ? '' : 's'}, ${money(amount)} ${label}; purchased volume unknown, dollars only` };
  };

  // Invoices we can judge for payment speed: paid, or still open and already past `within` days.
  const judged = (within: number) =>
    b.history
      .filter((h) => h.purchaseDate)
      .map((h) => {
        const age = ageOf(h.purchaseDate);
        const paid = h.balance <= 0 && h.paidDate && h.paidDate >= h.purchaseDate;
        const took = paid ? days(h.purchaseDate, h.paidDate as string) : null;
        const slow = paid ? (took as number) > within : h.balance > 0 && age > within ? true : null;
        return { age, took, slow };
      })
      .filter((x) => x.slow !== null);

  const evals: Record<ParamKey, (p: ParamConfig) => Eval> = {
    bucket_46_60: (p) => bucketEval(p, inGroup(46, 60), 'open at 46-60 days'),
    bucket_61_90: (p) => bucketEval(p, inGroup(61, 90), 'open at 61-90 days'),
    bucket_90_plus: (p) => bucketEval(p, inGroup(91, Infinity), 'open past 90 days'),
    payment_performance: (p) => {
      const t = p.thresholds;
      const j = judged(t.withinDays);
      if (j.length < t.minSample) return { score: null, detail: '', missing: `Only ${j.length} judged invoice${j.length === 1 ? '' : 's'}, needs ${t.minSample}` };
      const inTime = j.filter((x) => x.slow === false).length;
      const pct = (inTime / j.length) * 100;
      return { score: interpolate(pct, t.best, t.worst), detail: `${inTime} of ${j.length} judged invoices paid within ${t.withinDays} days = ${r1(pct)}%` };
    },
    claims_disputes: (p) => {
      const names = new Set(config.claimCategories.map((n) => n.trim().toLowerCase()));
      const flagged = aging.filter((a) => a.categoryNames.some((n) => names.has(n.trim().toLowerCase())));
      if (volumeCount === 0) return { score: null, detail: '', missing: 'No purchased invoices on record to compare against' };
      const pct = (flagged.length / volumeCount) * 100;
      return { score: interpolate(pct, p.thresholds.best, p.thresholds.worst), detail: `${flagged.length} open claim/dispute invoice${flagged.length === 1 ? '' : 's'} of ${volumeCount} purchased = ${r1(pct)}%` };
    },
    recent_trend: (p) => {
      const t = p.thresholds;
      const rows = b.history.filter((h) => h.purchaseDate);
      const mine = (lo: number, hi: number) =>
        rows
          .map((h) => ({ h, age: ageOf(h.purchaseDate) }))
          .filter((x) => x.age >= lo && x.age <= hi)
          .map((x) => {
            const paid = x.h.balance <= 0 && x.h.paidDate && x.h.paidDate >= x.h.purchaseDate;
            return paid ? days(x.h.purchaseDate, x.h.paidDate as string) > t.withinDays : x.h.balance > 0 && x.age > t.withinDays ? true : null;
          })
          .filter((s): s is boolean => s !== null);
      const recent = mine(0, t.recentDays);
      const earlier = mine(t.recentDays + 1, t.earlierDays);
      if (recent.length < t.minSample || earlier.length < t.minSample) return { score: null, detail: '', missing: `Needs ${t.minSample} judged invoices in both periods (has ${recent.length} recent, ${earlier.length} earlier)` };
      const share = (xs: boolean[]) => (xs.filter(Boolean).length / xs.length) * 100;
      const change = share(recent) - share(earlier);
      return { score: interpolate(Math.max(0, change), t.best, t.worst), detail: `Slow share ${r1(share(earlier))}% earlier, ${r1(share(recent))}% recently (${change >= 0 ? '+' : ''}${r1(change)} points)` };
    },
    aging_total: (p) => unknownBroker ? { score: null, detail: '', missing: NO_HISTORY } : ({ score: interpolate(agingBalance, p.thresholds.best, p.thresholds.worst), detail: `${money(agingBalance)} open past 45 days` }),
    aging_count: (p) => unknownBroker ? { score: null, detail: '', missing: NO_HISTORY } : ({ score: interpolate(aging.length, p.thresholds.best, p.thresholds.worst), detail: `${aging.length} invoice${aging.length === 1 ? '' : 's'} open past 45 days` }),
    aging_severity: (p) => {
      if (unknownBroker) return { score: null, detail: '', missing: NO_HISTORY };
      if (aging.length === 0) return { score: 100, detail: 'Nothing open past 45 days' };
      const avg = aging.reduce((t, a) => t + a.age * a.balance, 0) / agingBalance;
      return { score: interpolate(avg, p.thresholds.best, p.thresholds.worst), detail: `Balance-weighted average age ${r1(avg)} days` };
    },
    avg_days: (p) => {
      const took = judged(Infinity).map((x) => x.took).filter((x): x is number => x !== null);
      if (took.length < p.thresholds.minSample) return { score: null, detail: '', missing: `Only ${took.length} paid invoice${took.length === 1 ? '' : 's'}, needs ${p.thresholds.minSample}` };
      const avg = took.reduce((t, x) => t + x, 0) / took.length;
      return { score: interpolate(avg, p.thresholds.best, p.thresholds.worst), detail: `Average ${r1(avg)} days over ${took.length} paid invoices` };
    },
  };

  const enabled = PARAM_KEYS.filter((k) => config.params[k]?.enabled);
  const enabledWeight = enabled.reduce((t, k) => t + config.params[k].weight, 0);
  const raw = enabled.map((k) => ({ k, e: evals[k](config.params[k]) }));
  const haveWeight = raw.filter((x) => x.e.score !== null).reduce((t, x) => t + config.params[x.k].weight, 0);
  const coverage = enabledWeight > 0 ? (haveWeight / enabledWeight) * 100 : 0;

  const parameters: ParamResult[] = raw.map(({ k, e }) => {
    const w = config.params[k].weight;
    const eff = e.score !== null && haveWeight > 0 ? (w / haveWeight) * 100 : 0;
    return {
      key: k,
      label: PARAM_CATALOG[k].label,
      weight: w,
      effectiveWeight: r1(eff),
      score: e.score === null ? null : r1(e.score),
      detail: e.detail,
      contribution: e.score === null ? null : r1((e.score * eff) / 100),
      missing: e.missing ?? null,
    };
  });

  const exposure = { agingBalance, agingCount: aging.length, volume, volumeCount };
  if (enabled.length === 0 || coverage < config.minCoverage || haveWeight === 0) {
    return { brokerKey: b.brokerKey, brokerName: b.brokerName, score: null, classification: null, coverage: r1(coverage), parameters, exposure, note: `Not enough data to score: ${r1(coverage)}% of the scoring weight has data, ${config.minCoverage}% is needed.` };
  }
  const score = r1(raw.reduce((t, x) => (x.e.score === null ? t : t + (x.e.score * config.params[x.k].weight) / haveWeight), 0));
  return { brokerKey: b.brokerKey, brokerName: b.brokerName, score, classification: classify(score, config.classifications), coverage: r1(coverage), parameters, exposure, note: coverage < 100 ? 'Some parameters had no data and were left out; the others carry their weight.' : null };
}
