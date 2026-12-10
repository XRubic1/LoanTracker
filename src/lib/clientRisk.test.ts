import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { riskScore, type RiskInput } from './clientRisk';
import { DEFAULT_RISK_WEIGHTS, resetRiskWeights, saveRiskWeights } from './clientRiskWeights';

// These tests check the scoring maths with a fixed set of points, whatever the current defaults are.
const FIXED = { ...DEFAULT_RISK_WEIGHTS, insuranceUrgent: 35, insuranceSoon: 20, fatalAccident: 25, loanPastDue: 20, fuelOpen: 10, aging60: 15, aging45: 5, batchesQuietLong: 25, batchesQuiet: 20, salesDownBig: 20, salesDown: 15, salesUpBig: -10, salesUp: -5, warningNote: 10, needsReview: 15, newClient: 10, alwaysVerified: 10, mediumAt: 20, highAt: 50 };
beforeEach(() => saveRiskWeights(FIXED));
afterEach(() => resetRiskWeights());

const base: RiskInput = {
  client: { warning_note: null },
  facts: { insurance: [], loansPastDue: 0, fuelOwed: 0 },
  fatalAccident: false,
  needsReview: false,
  newClient: false,
  alwaysVerified: false,
};

describe('client risk score', () => {
  it('is 0 and low with no signals', () => {
    expect(riskScore(base)).toEqual({ score: 0, level: 'low', reasons: [] });
  });
  it('adds points with the reason for each', () => {
    const r = riskScore({ ...base, fatalAccident: true, client: { warning_note: 'DO NOT BUY' }, facts: { ...base.facts, loansPastDue: 2, fuelOwed: 50 } });
    expect(r.score).toBe(65);
    expect(r.level).toBe('high');
    expect(r.reasons).toContain('+20 2 loans past due');
  });
  it('counts a cancelled policy and stops at 100', () => {
    const cancelled = [{ status: 'Cancelled' }] as never;
    const r = riskScore({ ...base, fatalAccident: true, needsReview: true, alwaysVerified: true, client: { warning_note: 'x' }, facts: { insurance: cancelled, loansPastDue: 1, fuelOwed: 10 } });
    expect(r.score).toBe(100);
  });
  it('a new client in the verification period is a medium-low signal', () => {
    expect(riskScore({ ...base, newClient: true }).score).toBe(10);
    expect(riskScore({ ...base, needsReview: true, newClient: true }).score).toBe(15);
  });
});

describe('risk from batches and sales', () => {
  it('counts a client that stopped sending, longer being worse', () => {
    expect(riskScore({ ...base, batches: { kind: 'quiet', daysSince: 9 } }).score).toBe(20);
    expect(riskScore({ ...base, batches: { kind: 'quiet', daysSince: 20 } }).score).toBe(25);
    expect(riskScore({ ...base, batches: { kind: 'slowed', daysSince: 3 } }).score).toBe(0);
  });
  it('counts falling sales, a big fall more', () => {
    expect(riskScore({ ...base, sales: { falling: true, percent: -40 } }).reasons).toEqual(['+15 sales down 40%']);
    expect(riskScore({ ...base, sales: { falling: true, percent: -70 } }).score).toBe(20);
    expect(riskScore({ ...base, sales: { falling: false, percent: -10 } }).score).toBe(0);
  });
});

describe('rising sales lower the score', () => {
  it('takes a little off, more for a big rise, never below 0', () => {
    const warn = { ...base, client: { warning_note: 'x' } };
    expect(riskScore({ ...warn, sales: { falling: false, percent: 25 } }).score).toBe(5);
    expect(riskScore({ ...warn, sales: { falling: false, percent: 80 } }).score).toBe(0);
    expect(riskScore({ ...base, sales: { falling: false, percent: 80 } }).score).toBe(0);
    expect(riskScore({ ...warn, sales: { falling: false, percent: 25 } }).reasons).toContain('-5 sales up 25%');
    expect(riskScore({ ...warn, sales: { falling: false, percent: 10 } }).score).toBe(10);
  });
});
