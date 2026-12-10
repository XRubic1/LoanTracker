import { describe, expect, it } from 'vitest';
import { significantGrowth, type GrowthInput } from './brokerGrowth';

const row = (o: Partial<GrowthInput>): GrowthInput => ({ accountId: 1, client: 'A', broker: 'B', current: 0, previous: 0, currentCount: 1, ...o });

describe('significant broker growth', () => {
  it('keeps big jumps and new brokers, biggest increase first', () => {
    const out = significantGrowth([
      row({ broker: 'x', current: 60000, previous: 30000 }),
      row({ broker: 'new', current: 40000, previous: 0 }),
      row({ broker: 'TRU FUNDING LLC', current: 90000, previous: 0 }),
      row({ broker: 'tiny', current: 3000, previous: 100 }),
      row({ broker: 'slow', current: 31000, previous: 30000 }),
      row({ broker: 'down', current: 1000, previous: 9000 }),
    ]);
    expect(out.map((r) => r.broker)).toEqual(['new', 'x']);
    expect(out[0].isNew).toBe(true);
    expect(out[1].percent).toBe(100);
    expect(out.some((r) => /tru funding/i.test(r.broker))).toBe(false);
  });
});

import { growthStory } from './brokerGrowth';

describe('growth story', () => {
  const w = (week: string, broker: number, total: number) => ({ week, broker, total });
  it('finds the first week, the take-off and the share', () => {
    const s = growthStory([w('01', 0, 10000), w('02', 5000, 20000), w('03', 5000, 20000), w('04', 6000, 20000), w('05', 30000, 40000), w('06', 40000, 50000)]);
    expect(s.firstWeek).toBe('02');
    expect(s.tookOffWeek).toBe('05');
    expect(Math.round(s.shareThen ?? 0)).toBe(46);
    expect(s.shareNow).not.toBeNull();
  });
  it('is empty when the broker never appears', () => {
    expect(growthStory([w('01', 0, 100)]).firstWeek).toBeNull();
  });
});
