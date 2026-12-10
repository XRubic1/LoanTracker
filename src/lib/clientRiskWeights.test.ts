import { afterEach, describe, expect, it } from 'vitest';
import { riskScore, type RiskInput } from './clientRisk';
import { DEFAULT_RISK_WEIGHTS, getRiskWeights, resetRiskWeights, saveRiskWeights } from './clientRiskWeights';

const base: RiskInput = {
  client: { warning_note: null },
  facts: { insurance: [], loansPastDue: 1, fuelOwed: 0 },
  fatalAccident: false,
  needsReview: false,
  newClient: false,
  alwaysVerified: false,
};

afterEach(() => resetRiskWeights());

describe('editable client risk points', () => {
  it('starts at the defaults', () => {
    expect(getRiskWeights()).toEqual(DEFAULT_RISK_WEIGHTS);
    expect(riskScore(base).score).toBe(DEFAULT_RISK_WEIGHTS.loanPastDue);
  });
  it('uses changed points in the score, reasons and levels', () => {
    saveRiskWeights({ ...DEFAULT_RISK_WEIGHTS, loanPastDue: 55 });
    const r = riskScore(base);
    expect(r.score).toBe(55);
    expect(r.level).toBe('high');
    expect(r.reasons).toContain('+55 1 loan past due');
  });
  it('moves the level thresholds and clamps wild input', () => {
    saveRiskWeights({ ...DEFAULT_RISK_WEIGHTS, mediumAt: 30, loanPastDue: 500 });
    expect(getRiskWeights().loanPastDue).toBe(100);
    saveRiskWeights({ ...DEFAULT_RISK_WEIGHTS, mediumAt: 60 });
    expect(riskScore(base).level).toBe('low');
  });
  it('reset brings the defaults back', () => {
    saveRiskWeights({ ...DEFAULT_RISK_WEIGHTS, loanPastDue: 1 });
    resetRiskWeights();
    expect(riskScore(base).score).toBe(DEFAULT_RISK_WEIGHTS.loanPastDue);
  });
});

import { riskActivity } from './clientRisk';

describe('client that stopped sending batches', () => {
  it('counts no batches for 14+ days (or ever) as quiet with sales down 100%', () => {
    const none = riskActivity({ kind: null, daysSince: null }, null, false);
    expect(none.batches).toEqual({ kind: 'quiet', daysSince: 14 });
    expect(none.sales).toEqual({ falling: true, percent: -100 });
    const w = DEFAULT_RISK_WEIGHTS;
    const r = riskScore({ ...base, facts: { insurance: [], loansPastDue: 0, fuelOwed: 20, loanOwed: 5000 }, batches: none.batches, sales: none.sales });
    expect(r.score).toBe(Math.min(100, w.fuelOpen + w.owesLoan + w.batchesQuietLong + w.owesWhileQuiet + w.salesDownBig));
  });
  it('leaves new clients and recent senders alone', () => {
    expect(riskActivity({ kind: null, daysSince: null }, null, true)).toEqual({ batches: { kind: null, daysSince: null }, sales: null });
    expect(riskActivity({ kind: null, daysSince: 3 }, null, false).sales).toBeNull();
  });
});

describe('no active insurance', () => {
  it('adds points when every policy is inactive or out', () => {
    const ins = (status: string) => ({ status }) as never;
    const f = (list: never[]) => ({ ...base, facts: { insurance: list, loansPastDue: 0, fuelOwed: 0 } });
    expect(riskScore(f([ins('Inactive')])).score).toBe(DEFAULT_RISK_WEIGHTS.noInsurance);
    expect(riskScore(f([ins('Inactive'), ins('OK')])).score).toBe(0);
    expect(riskScore(f([])).score).toBe(0);
  });
});
