import { describe, expect, it } from 'vitest';
import { daysLeft, movedMessage } from './movedBanner';

describe('moved banner countdown', () => {
  it('counts 10 days on the day of the notice and 0 from the end day', () => {
    expect(daysLeft(new Date(2026, 11, 18, 12))).toBe(10);
    expect(daysLeft(new Date(2026, 11, 27, 9))).toBe(1);
    expect(daysLeft(new Date(2026, 11, 28, 0, 1))).toBe(0);
    expect(daysLeft(new Date(2027, 0, 5))).toBe(0);
  });
  it('words the last day and the end', () => {
    expect(movedMessage(10)).toContain('10 days until this link goes inactive');
    expect(movedMessage(1)).toContain('tomorrow');
    expect(movedMessage(0)).toContain('no longer active');
  });
});
