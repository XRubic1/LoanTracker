import { describe, expect, it } from 'vitest';
import { buildBrokers, DEFAULT_RULES, scoreBroker, type BrokerMonthRow } from './brokerRisk';

const row = (month: string, over: Partial<BrokerMonthRow> = {}): BrokerMonthRow => ({
  broker_key: 'ACME',
  broker_name: 'ACME LOGISTICS',
  month,
  billed_count: 10,
  billed_amount: 20000,
  paid_count: 10,
  paid_amount: 20000,
  days_sum: 250,
  days_count: 10,
  late_count: 0,
  open_count: 0,
  open_amount: 0,
  open45_count: 0,
  open45_amount: 0,
  clients: 1,
  ...over,
});

const TODAY = '2026-12-08';

describe('buildBrokers', () => {
  it('works out the average days to pay and totals', () => {
    const [b] = buildBrokers([row('2026-01-01'), row('2026-02-01')], TODAY);
    expect(b.avgDays).toBe(25);
    expect(b.billed.count).toBe(20);
    expect(b.slowShare).toBe(0);
    expect(b.delayStart).toBeNull();
  });

  it('finds the month the delays started after months of paying on time', () => {
    const months = ['2026-03-01', '2026-04-01', '2026-05-01', '2026-06-01', '2026-07-01', '2026-08-01', '2026-09-01'];
    const rows = months.map((m, i) => row(m, i >= 4 ? { late_count: 5, days_sum: 550, paid_count: 5, open45_count: 0 } : {}));
    const [b] = buildBrokers(rows, TODAY);
    expect(b.delayStart).toBe('2026-07-01');
    expect(b.recentSlow).not.toBeNull();
  });

  it('says always when it never paid well', () => {
    const [b] = buildBrokers([row('2026-01-01', { late_count: 6 }), row('2026-02-01', { late_count: 6 })], TODAY);
    expect(b.delayStart).toBe('always');
  });
});

describe('scoreBroker', () => {
  it('scores a fast payer low and explains it', () => {
    const [b] = buildBrokers([row('2026-01-01'), row('2026-02-01'), row('2026-03-01')], TODAY);
    const r = scoreBroker({ ...b, clients: 4 });
    expect(r.level).toBe('low');
    expect(r.reasons.some((x) => x.startsWith('-15'))).toBe(true);
  });

  it('scores a slow, owing broker high', () => {
    const [b] = buildBrokers([row('2026-01-01', { days_sum: 600, late_count: 8, open45_count: 2, open45_amount: 15000, open_amount: 15000, open_count: 2 })], TODAY);
    const r = scoreBroker(b);
    expect(r.score).toBeGreaterThanOrEqual(60);
    expect(r.level).toBe('high');
  });

  it('follows the changed points and the off switch', () => {
    const [b] = buildBrokers([row('2026-01-01', { days_sum: 600 })], TODAY);
    const off = DEFAULT_RULES.map((x) => (x.id === 'slowAvg' ? { ...x, enabled: false } : x));
    expect(scoreBroker(b, off).score).toBeLessThan(scoreBroker(b).score);
    const bigger = DEFAULT_RULES.map((x) => (x.id === 'slowAvg' ? { ...x, points: 50 } : x));
    expect(scoreBroker(b, bigger).score).toBeGreaterThan(scoreBroker(b).score);
  });
});
