import { describe, expect, it } from 'vitest';
import { inBusinessHours } from './nightlyWindow';
import { movements, newBatches } from './hourlySync';

const row = (o: Partial<Parameters<typeof movements>[0][number]>) => ({ invoiceKey: 1, invNo: '10', activity: 'Pmt', description: '', date: '2026-12-09', ...o });

describe('movements', () => {
  it('keeps payments and charge backs, newest payment day per invoice', () => {
    const out = movements([row({ date: '2026-12-08' }), row({ date: '2026-12-09' }), row({ invoiceKey: 2, activity: 'Fee', description: 'Charge back 77' }), row({ invoiceKey: 3, activity: 'Held' }), row({ invoiceKey: 0 })]);
    expect(out.find((m) => m.invoiceKey === 1)).toMatchObject({ paidDate: '2026-12-09', chargeback: false });
    expect(out.find((m) => m.invoiceKey === 2)).toMatchObject({ paidDate: null, chargeback: true });
    expect(out).toHaveLength(2);
  });
});

describe('newBatches', () => {
  it('returns only batches not seen before', () => {
    expect(newBatches([{ batchNo: 1 }, { batchNo: 2 }], new Set([1]))).toEqual([{ batchNo: 2 }]);
  });
});

describe('inBusinessHours', () => {
  it('is Monday to Friday 08:00-17:59 in Skopje, in winter and summer', () => {
    expect(inBusinessHours(new Date('2026-12-09T07:30:00Z'))).toBe(true); // Wed 08:30 CET
    expect(inBusinessHours(new Date('2026-12-09T16:59:00Z'))).toBe(true); // 17:59 CET
    expect(inBusinessHours(new Date('2026-12-09T17:00:00Z'))).toBe(false); // 18:00
    expect(inBusinessHours(new Date('2026-12-09T06:59:00Z'))).toBe(false); // 07:59
    expect(inBusinessHours(new Date('2026-07-08T06:30:00Z'))).toBe(true); // Wed 08:30 CEST
    expect(inBusinessHours(new Date('2026-12-12T09:00:00Z'))).toBe(false); // Saturday
  });
});
