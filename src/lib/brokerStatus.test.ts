import { describe, expect, it } from 'vitest';
import { isStatus, movement, recommendation, shouldRecord } from './brokerStatus';

describe('movement', () => {
  it('calls a rise an improvement and a fall a deterioration', () => {
    expect(movement(72, 65)).toEqual({ delta: 7, direction: 'improving' });
    expect(movement(50, 61.5)).toEqual({ delta: -11.5, direction: 'deteriorating' });
    expect(movement(60, 60.2).direction).toBe('steady');
  });
  it('is unknown without both scores', () => {
    expect(movement(70, null).direction).toBe('unknown');
    expect(movement(null, 70).delta).toBeNull();
  });
});

describe('recommendation', () => {
  it('only suggests, by classification, and never when the status already matches', () => {
    expect(recommendation('high', 'normal')).toMatch(/Restricted/);
    expect(recommendation('high', 'restricted')).toBeNull();
    expect(recommendation('elevated', 'normal')).toMatch(/Monitor/);
    expect(recommendation('elevated', 'monitor')).toBeNull();
    expect(recommendation('low', 'normal')).toBeNull();
    expect(recommendation(null, 'normal')).toBeNull();
  });
});

describe('shouldRecord', () => {
  const last = { score: 70, classification: 'moderate', configVersion: 1 };
  it('records the first score, but not the first "no score"', () => {
    expect(shouldRecord(null, { score: 55, classification: 'elevated', configVersion: 1 })).toBe(true);
    expect(shouldRecord(null, { score: null, classification: null, configVersion: 1 })).toBe(false);
  });
  it('skips an unchanged score and records a change in score, class or configuration', () => {
    expect(shouldRecord(last, { score: 70, classification: 'moderate', configVersion: 1 })).toBe(false);
    expect(shouldRecord(last, { score: 71.2, classification: 'moderate', configVersion: 1 })).toBe(true);
    expect(shouldRecord(last, { score: 70, classification: 'moderate', configVersion: 2 })).toBe(true);
    expect(shouldRecord(last, { score: 79, classification: 'low', configVersion: 1 })).toBe(true);
    expect(shouldRecord(last, { score: null, classification: null, configVersion: 1 })).toBe(true);
  });
});

describe('isStatus', () => {
  it('accepts only the four statuses', () => {
    expect(isStatus('do_not_purchase')).toBe(true);
    expect(isStatus('banned')).toBe(false);
  });
});
