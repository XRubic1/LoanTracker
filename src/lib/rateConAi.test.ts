import { describe, expect, it } from 'vitest';
import { checkAnswer } from '@/lib/rateConAi';

const text = 'Pickup: Acme Foods, 12 Main St, Dayton, OH 45402\nDeliver to: Big Mart, Dallas, TX 75201\nCarrier: Blue Road Transport LLC\nTotal Rate: $1,150.00\nLoad # 5566778';

describe('checkAnswer', () => {
  it('keeps answers whose quote is on the pages', () => {
    const found = checkAnswer(
      {
        pickup: [{ place: 'Dayton, OH', quote: 'Dayton, OH 45402' }],
        delivery: [{ place: 'Dallas, TX', quote: 'Big Mart, Dallas, TX 75201' }],
        carrier: { value: 'Blue Road Transport LLC', quote: 'Carrier: Blue Road Transport LLC' },
        load: { value: '5566778', quote: 'Load # 5566778' },
        amount: { value: 1150, quote: 'Total Rate: $1,150.00' },
      },
      text,
      ['pickup', 'delivery', 'carrier', 'load', 'amount']
    );
    expect(found.stops.map((s) => `${s.type} ${s.place} ${s.zip}`)).toEqual(['pickup Dayton, OH 45402', 'delivery Dallas, TX 75201']);
    expect(found).toMatchObject({ carrier: 'Blue Road Transport LLC', load: '5566778', amount: 1150 });
  });

  it('drops anything not on the pages', () => {
    const found = checkAnswer(
      {
        pickup: [{ place: 'Reno, NV', quote: 'Reno, NV 89501' }],
        delivery: [{ place: 'Austin, TX', quote: 'Dallas, TX 75201' }],
        load: { value: '1234567', quote: 'Load # 5566778' },
        amount: { value: 900, quote: 'Total Rate: $1,150.00' },
      },
      text,
      ['pickup', 'delivery', 'load', 'amount']
    );
    expect(found).toEqual({ stops: [] });
  });

  it('ignores fields that were not asked for', () => {
    expect(checkAnswer({ carrier: { value: 'Blue Road Transport LLC', quote: 'Carrier: Blue Road Transport LLC' } }, text, ['pickup']).carrier).toBeUndefined();
  });
});

import { checkVerified } from '@/lib/rateConAi';
describe('checkVerified', () => {
  const billed = { broker: 'Mountaincoast LLC', carrier: '015 Logistics', load: 'L-10353', amount: 2060 };
  const page = 'Mountaincoast LLC\nCarrier: 015 Logistics, LLC\nLoad L-10353\nTotal Rate $2,060.00';
  it('keeps confirmations quoted from the pages', () => {
    const ok = checkVerified(
      { carrier: { present: true, quote: 'Carrier: 015 Logistics, LLC' }, load: { present: true, quote: 'Load L-10353' }, amount: { present: true, quote: 'Total Rate $2,060.00' } },
      page,
      billed,
      ['carrier', 'load', 'amount']
    );
    expect(Object.keys(ok)).toEqual(['carrier', 'load', 'amount']);
  });
  it('rejects a quote that is not on the pages or does not hold the billed value', () => {
    const ok = checkVerified(
      { carrier: { present: true, quote: 'Carrier: Other Hauling' }, load: { present: true, quote: 'Load L-99999' }, amount: { present: true, quote: 'Total Rate $2,060.00' } },
      page,
      { ...billed, amount: 60 },
      ['carrier', 'load', 'amount']
    );
    expect(ok).toEqual({});
  });
});

import { reviewStops } from '@/lib/rateConAi';
describe('reviewStops', () => {
  const s = (type: 'pickup' | 'delivery', place: string) => ({ type, place, zip: '' });
  it('agrees when the lists are the same', () => {
    expect(reviewStops([s('pickup', 'A, OH'), s('delivery', 'B, TX')], { stops: [s('delivery', 'B, TX'), s('pickup', 'A, OH')] }).verdict).toBe('same');
  });
  it('corrects the reader with the AI list when both kinds are there', () => {
    const r = reviewStops([s('pickup', 'A, OH'), s('pickup', 'X, IL'), s('pickup', 'C, MO')], { stops: [s('pickup', 'A, OH'), s('delivery', 'B, TX')] });
    expect(r).toEqual({ verdict: 'fixed', stops: [s('pickup', 'A, OH'), s('delivery', 'B, TX')] });
  });
  it('does not trust an answer without a pickup and a delivery', () => {
    expect(reviewStops([s('pickup', 'A, OH')], { stops: [s('pickup', 'A, OH')] }).verdict).toBe('unsure');
  });
});
