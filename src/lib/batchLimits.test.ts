import { describe, expect, it } from 'vitest';
import { standingLines } from '@/lib/batchLimits';

const base = { claims: [], clientLimit: null, clientOpen: 0, ownLimit: null, ownOpen: 0, batch: 0 };

describe('standingLines', () => {
  it('says nothing without claims or limits', () => expect(standingLines(base)).toEqual([]));
  it('warns when the batch pushes the client over its limit', () => {
    const [l] = standingLines({ ...base, clientLimit: 10000, clientOpen: 8000, batch: 3000 });
    expect(l.tone).toBe('red');
    expect(l.text).toContain('goes over the client limit');
  });
  it('warns when already over', () => expect(standingLines({ ...base, ownLimit: 1000, ownOpen: 1500 })[0].text).toContain('Already over the credit limit'));
  it('warns softly near the limit', () => expect(standingLines({ ...base, clientLimit: 10000, clientOpen: 8500, batch: 1000 })[0].tone).toBe('yellow'));
  it('lists a claim first', () => {
    const claim = { id: 1, brokerKey: 'A', brokerName: 'Acme', clientId: 1, clientName: 'C', amount: 500, accountOnHold: true, resolved: false, note: '', claimDate: '2026-12-01' };
    expect(standingLines({ ...base, claims: [claim] })[0].text).toBe('Acme claims $500, whole account on hold');
  });
});
