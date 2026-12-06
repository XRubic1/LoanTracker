import { describe, expect, it } from 'vitest';
import { costOf, formatCost, totalUsage } from './aiCost';

describe('AI cost', () => {
  it('prices a call at list price per million tokens', () => {
    expect(costOf({ model: 'gpt-4o-mini', input: 1_000_000, output: 1_000_000 })).toBeCloseTo(0.75, 6);
    expect(costOf({ model: 'claude-haiku-5-5', input: 10_000, output: 2_000 })).toBeCloseTo(0.02, 6);
    expect(costOf({ model: 'gpt-4o-mini-2024', input: 1000, output: 0 })).toBeCloseTo(0.00015, 8);
    expect(costOf({ model: 'some-new-model', input: 5, output: 5 })).toBeNull();
  });

  it('adds up runs: calls, tokens and cost, using the saved cost when there is one', () => {
    const total = totalUsage([
      { model: 'gpt-4o-mini', calls: 3, input: 100_000, output: 10_000, cost: null },
      { model: 'gpt-4o-mini', calls: 2, input: 50_000, output: 5_000, cost: 0.0105 },
      { model: null, calls: 0, input: 0, output: 0 },
    ]);
    expect(total.calls).toBe(5);
    expect(total.input).toBe(150_000);
    expect(total.output).toBe(15_000);
    expect(total.cost).toBeCloseTo(0.021 + 0.0105, 6);
    expect(total.unpriced).toBe(0);
  });

  it('counts runs with no known price instead of guessing', () => {
    const total = totalUsage([{ model: 'mystery', calls: 1, input: 10, output: 10 }, { model: 'gpt-4o', calls: 1, input: 1_000_000, output: 0 }]);
    expect(total.unpriced).toBe(1);
    expect(total.cost).toBe(2.5);
  });

  it('shows small amounts with enough digits', () => {
    expect(formatCost(0)).toBe('$0');
    expect(formatCost(0.0213)).toBe('$0.0213');
    expect(formatCost(0.0031)).toBe('$0.0031');
    expect(formatCost(0.42)).toBe('$0.42');
    expect(formatCost(12.3456)).toBe('$12.35');
  });
});
