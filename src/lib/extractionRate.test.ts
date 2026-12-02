import { describe, expect, it } from 'vitest';
import type { Reading } from '@/lib/batchReading';
import type { RateCon, Stop } from '@/lib/rateCon';
import { addCounts, extractionOf, isComplete, noExtraction, percent, summariseExtraction } from '@/lib/extractionRate';

const who = { accountId: 1, invoiceKey: 10, brokerKey: 'quillhaul', brokerName: 'QUILLHAUL INC' };
const stop = (type: Stop['type']): Stop => ({ type, place: 'Springfield, ST', zip: '00000' });
const reading = (rateCon: Partial<RateCon>): Reading =>
  ({ rateCon: { pages: [], amount: null, amountLine: null, carrier: null, load: null, broker: null, stops: [], domains: [], ...rateCon } }) as unknown as Reading;

describe('extractionOf', () => {
  it('counts a rate con with everything read as complete', () => {
    const row = extractionOf(who, reading({ amount: 1200, load: 'L123456', broker: 'Quillhaul', stops: [stop('pickup'), stop('delivery')] }));
    expect(row).toMatchObject({ textFound: true, amount: true, load: true, pickup: true, delivery: true, broker: true });
    expect(isComplete(row)).toBe(true);
  });

  it('is incomplete when one thing is missing, and says which', () => {
    const row = extractionOf(who, reading({ amount: 0, load: 'L1', stops: [stop('pickup')] }));
    // An amount of zero was still found; there is no delivery stop.
    expect(row).toMatchObject({ textFound: true, amount: true, load: true, pickup: true, delivery: false, broker: false });
    expect(isComplete(row)).toBe(false);
  });

  it('counts a scan or a missing rate con as nothing found', () => {
    const row = extractionOf(who, null);
    expect(row).toMatchObject({ textFound: false, amount: false, load: false, pickup: false, delivery: false });
    expect(isComplete(row)).toBe(false);
  });
});

describe('the rate', () => {
  it('adds brokers together and rounds to a whole percent', () => {
    const a = { ...noExtraction(), invoices: 12, textFound: 12, complete: 10 };
    const b = { ...noExtraction(), invoices: 3, textFound: 1, complete: 0 };
    const { total } = summariseExtraction({ a, b });
    expect(total).toMatchObject({ invoices: 15, textFound: 13, complete: 10 });
    expect(addCounts(a, b)).toEqual(total);
    expect(percent(total.complete, total.invoices)).toBe(67);
    expect(percent(0, 0)).toBeNull();
  });
});
