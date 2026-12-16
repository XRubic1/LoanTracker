import { describe, expect, it } from 'vitest';
import { classify, DEFAULT_CONFIG, interpolate, scoreBroker, validateConfig, type AgingInvoice, type BrokerInputs, type HistoryInvoice, type RiskConfig } from './riskScoring';

const TODAY = '2026-12-10';
const iso = (daysAgo: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - daysAgo * 86_400_000).toISOString().slice(0, 10);
const clone = (): RiskConfig => JSON.parse(JSON.stringify(DEFAULT_CONFIG));

/** `n` paid invoices purchased starting `start` days ago, each paid `took` days after purchase. */
const paid = (n: number, start: number, took: number, amount = 1000): HistoryInvoice[] =>
  Array.from({ length: n }, (_, i) => ({ amount, balance: 0, purchaseDate: iso(start + i), paidDate: iso(start + i - took) }));
const old = (balance: number, ageDays: number, categoryNames: string[] = []): AgingInvoice => ({ balance, purchaseDate: iso(ageDays), categoryNames });
const broker = (o: Partial<BrokerInputs>): BrokerInputs => ({ brokerKey: 'A', brokerName: 'A', history: [], aging: [], ...o });

describe('interpolate', () => {
  it('goes from 100 at best to 0 at worst, either direction', () => {
    expect(interpolate(0, 0, 10)).toBe(100);
    expect(interpolate(5, 0, 10)).toBe(50);
    expect(interpolate(20, 0, 10)).toBe(0);
    expect(interpolate(95, 90, 50)).toBe(100);
    expect(interpolate(70, 90, 50)).toBe(50);
  });
});

describe('default configuration', () => {
  it('is valid, with the specified weights and classifications', () => {
    expect(validateConfig(DEFAULT_CONFIG)).toEqual([]);
    const w = DEFAULT_CONFIG.params;
    expect([w.bucket_46_60.weight, w.bucket_61_90.weight, w.bucket_90_plus.weight, w.payment_performance.weight, w.claims_disputes.weight, w.recent_trend.weight]).toEqual([25, 20, 20, 20, 10, 5]);
    expect(classify(80, DEFAULT_CONFIG.classifications).label).toBe('Low Risk');
    expect(classify(79.9, DEFAULT_CONFIG.classifications).label).toBe('Moderate Risk');
    expect(classify(59, DEFAULT_CONFIG.classifications).label).toBe('Elevated Risk');
    expect(classify(39, DEFAULT_CONFIG.classifications).label).toBe('High Risk');
  });
});

describe('validateConfig', () => {
  it('rejects weights that do not add up to 100 among enabled parameters', () => {
    const c = clone();
    c.params.bucket_46_60.weight = 30;
    expect(validateConfig(c).join(' ')).toMatch(/add up to 105%/);
  });
  it('ignores the weight of a disabled parameter', () => {
    const c = clone();
    c.params.avg_days.weight = 40;
    expect(validateConfig(c)).toEqual([]);
  });
  it('rejects classification minimums that do not descend or do not reach 0', () => {
    const c = clone();
    c.classifications[1].min = 85;
    expect(validateConfig(c).length).toBeGreaterThan(0);
    const d = clone();
    d.classifications[3].min = 10;
    expect(validateConfig(d).join(' ')).toMatch(/start at 0/);
  });
});

describe('scoreBroker', () => {
  const history = [...paid(12, 60, 30), ...paid(6, 200, 30)];
  it('gives a clean broker a top score and a Low Risk class', () => {
    const s = scoreBroker(broker({ history }), DEFAULT_CONFIG, TODAY);
    expect(s.score).toBe(100);
    expect(s.classification?.label).toBe('Low Risk');
  });
  it('does not treat a broker with no data as perfect', () => {
    const s = scoreBroker(broker({}), DEFAULT_CONFIG, TODAY);
    // Age groups have data (nothing open, dollars only), but payment performance, claims and trend do not.
    expect(s.parameters.find((p) => p.key === 'payment_performance')?.missing).toBeTruthy();
    expect(s.parameters.find((p) => p.key === 'payment_performance')?.score).toBeNull();
    expect(s.score).toBeNull();
    expect(s.note).toMatch(/Not enough data/);
  });
  it('separates brokers by how large the late money is against what is bought from them', () => {
    const small = Array.from({ length: 10 }, () => old(20, 70));
    const big = Array.from({ length: 10 }, () => old(15000, 70));
    const a = scoreBroker(broker({ history, aging: small }), DEFAULT_CONFIG, TODAY);
    const b = scoreBroker(broker({ history, aging: big }), DEFAULT_CONFIG, TODAY);
    expect(a.score!).toBeGreaterThan(b.score!);
    expect(a.exposure.agingBalance).toBe(200);
    expect(b.exposure.agingBalance).toBe(150000);
  });
  it('counts each aging invoice in exactly one age group', () => {
    const s = scoreBroker(broker({ history, aging: [old(1000, 50), old(1000, 61), old(1000, 91)] }), DEFAULT_CONFIG, TODAY);
    const detail = (k: string) => s.parameters.find((p) => p.key === k)!.detail;
    expect(detail('bucket_46_60')).toMatch(/^1 invoice, \$1,000/);
    expect(detail('bucket_61_90')).toMatch(/^1 invoice, \$1,000/);
    expect(detail('bucket_90_plus')).toMatch(/^1 invoice, \$1,000/);
  });
  it('changes the score when a weight is changed', () => {
    const aging = [old(30000, 100)];
    const base = scoreBroker(broker({ history, aging }), DEFAULT_CONFIG, TODAY).score!;
    const c = clone();
    c.params.bucket_90_plus.weight = 5;
    c.params.payment_performance.weight = 35;
    const changed = scoreBroker(broker({ history, aging }), c, TODAY).score!;
    expect(changed).toBeGreaterThan(base);
  });
  it('penalises slow payment history and open invoices past the limit', () => {
    const slow = [...paid(10, 100, 70), ...paid(5, 160, 80)];
    const s = scoreBroker(broker({ history: slow }), DEFAULT_CONFIG, TODAY);
    expect(s.parameters.find((p) => p.key === 'payment_performance')!.score).toBe(0);
    expect(s.score!).toBeLessThan(100);
  });
  it('counts only claim and dispute categories in that parameter', () => {
    const aging = [old(100, 50, ['Claim']), old(100, 50, ['Paperwork Issue'])];
    const s = scoreBroker(broker({ history, aging }), DEFAULT_CONFIG, TODAY);
    expect(s.parameters.find((p) => p.key === 'claims_disputes')!.detail).toMatch(/^1 open claim/);
  });
  it('detects a worsening trend only when both periods have enough invoices', () => {
    const earlier = paid(8, 150, 20);
    const recent = paid(8, 5, 80);
    const s = scoreBroker(broker({ history: [...earlier, ...recent] }), DEFAULT_CONFIG, TODAY);
    expect(s.parameters.find((p) => p.key === 'recent_trend')!.score).toBe(0);
    const thin = scoreBroker(broker({ history: [...earlier, ...paid(1, 5, 80)] }), DEFAULT_CONFIG, TODAY);
    expect(thin.parameters.find((p) => p.key === 'recent_trend')!.missing).toBeTruthy();
  });
  it('is deterministic', () => {
    const input = broker({ history, aging: [old(5000, 80)] });
    expect(scoreBroker(input, DEFAULT_CONFIG, TODAY)).toEqual(scoreBroker(input, DEFAULT_CONFIG, TODAY));
  });
  it('renormalises weights over the parameters that have data', () => {
    const s = scoreBroker(broker({ history: paid(12, 60, 30) }), DEFAULT_CONFIG, TODAY);
    const eff = s.parameters.reduce((t, p) => t + p.effectiveWeight, 0);
    expect(Math.round(eff)).toBe(100);
  });
});
