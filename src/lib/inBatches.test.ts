import { describe, expect, it } from 'vitest';
import { atMost } from './inBatches';

describe('atMost', () => {
  it('keeps the order and never runs more than the limit', async () => {
    let running = 0;
    let peak = 0;
    const out = await atMost(3, [30, 5, 20, 1, 10, 2], async (ms) => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, ms));
      running -= 1;
      return ms * 2;
    });
    expect(out).toEqual([60, 10, 40, 2, 20, 4]);
    expect(peak).toBe(3);
  });
  it('does nothing for no items', async () => {
    expect(await atMost(3, [], async () => 1)).toEqual([]);
  });
});
