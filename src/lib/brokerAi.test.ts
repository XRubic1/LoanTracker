import { describe, expect, it } from 'vitest';
import { applyIdentity, checkIdentity } from '@/lib/brokerAi';
import { misreadOf } from '@/lib/domainAi';
import type { InvoiceOutcome } from '@/lib/batchMonitor';

const page = 'Broker: PGT Trucking Inc  Dispatch: ops@pgt-services.com  Carrier: 015 Logistics';
const answer = { broker: { name: 'PGT Trucking Inc', quote: 'Broker: PGT Trucking Inc' }, emails: [{ email: 'ops@pgt-services.com', quote: 'Dispatch: ops@pgt-services.com' }] };
const base: InvoiceOutcome = { invoiceNo: '3800', broker: 'PGT TRUCKING INC dba PGT FREIGHT', level: 'error', kind: 'not_on_rc', message: 'x', compared: true, expected: ['pgttrucking.com'] };

describe('checkIdentity', () => {
  it('keeps what is quoted from the pages', () => {
    expect(checkIdentity(answer, page)).toEqual({ name: 'PGT Trucking Inc', quote: 'Broker: PGT Trucking Inc', domains: ['pgt-services.com'] });
  });
  it('drops an answer whose quote is not on the pages', () => {
    expect(checkIdentity({ broker: { name: 'ECHO', quote: 'Broker: Echo Global' }, emails: [] }, page)).toBeNull();
  });
});

describe('applyIdentity', () => {
  const id = checkIdentity(answer, page)!;
  it('is a warning with a new domain, not a wrong broker, for the right company', () => {
    expect(applyIdentity(base, id, ['pgttrucking.com'])).toMatchObject({ level: 'warning', kind: 'new_domain', found: ['pgt-services.com'] });
  });
  const echo = { brokerKey: 'echo', brokerName: 'ECHO GLOBAL LOGISTICS', kind: 'domain', value: 'echo.com', status: 'confirmed', invoices: 9, batches: 3, example: null, reviewedBy: null } as const;
  it('is red when the rate con is for a broker the system knows', () => {
    const other = checkIdentity({ broker: { name: 'Echo Global Logistics', quote: 'Broker: Echo Global Logistics' }, emails: [] }, 'Broker: Echo Global Logistics')!;
    expect(applyIdentity(base, other, ['pgttrucking.com'], '', [echo], 'pgt')).toMatchObject({ level: 'error', kind: 'other_company' });
  });
  it('is not red for a name nobody knows or noise', () => {
    const byd = checkIdentity({ broker: { name: 'BYD Logistics', quote: 'Name: BYD Logistics' }, emails: [] }, 'Name: BYD Logistics')!;
    expect(applyIdentity(base, byd, ['pgttrucking.com'], '', [echo], 'pgt').kind).toBe('not_on_rc');
    const noise = checkIdentity({ broker: { name: 'EVVMIV', quote: "'EVVMIV" }, emails: [] }, "'EVVMIV")!;
    expect(applyIdentity(base, noise, ['pgttrucking.com'], '', [echo], 'pgt').kind).toBe('not_on_rc');
  });
  it('never clears a lookalike', () => {
    expect(applyIdentity({ ...base, kind: 'lookalike' }, id, ['pgttrucking.com']).level).toBe('error');
  });
  it('says so when the AI could not tell', () => {
    expect(applyIdentity(base, null, [])).toMatchObject({ level: 'error', aiChecked: true });
  });
});

describe('misreadOf', () => {
  it('takes landstar.cor for landstar.com', () => expect(misreadOf('landstar.cor', 'landstar.com')).toBe(true));
});

describe('mistakes seen on real rows', () => {
  it('ZIP LINE is Zipline', () => {
    const id = checkIdentity({ broker: { name: 'Zipline Logistics, LLC', quote: 'Zipline Logistics, LLC' }, emails: [] }, 'Zipline Logistics, LLC | Page 1')!;
    expect(applyIdentity({ ...base, broker: 'ZIP LINE LOGISTICS' }, id, ['zipline.com'])).not.toMatchObject({ kind: 'other_company' });
  });
  it('the carrier named as broker says nothing', () => {
    const id = checkIdentity({ broker: { name: 'AKINCI LOGISTICS LLC', quote: 'AKINCI LOGISTICS LLC' }, emails: [] }, 'AKINCI LOGISTICS LLC')!;
    const out = applyIdentity({ ...base, broker: 'JOHANSON TRANSPORTATION' }, id, ['johanson.com'], 'AKINCI LOGISTICS LLC');
    expect(out).toMatchObject({ level: 'error', kind: 'not_on_rc' });
    expect(out.message).toContain('carrier');
  });
  it('uses the company domain and skips an ignored one', () => {
    const id = checkIdentity({ broker: { name: 'PGT Trucking Inc', quote: 'Broker: PGT Trucking Inc' }, emails: [{ email: 'a@mail.pgt-services.com', quote: 'Dispatch: a@mail.pgt-services.com' }] }, 'Broker: PGT Trucking Inc Dispatch: a@mail.pgt-services.com')!;
    expect(id.domains).toEqual(['pgt-services.com']);
  });
});

import { identityFromImage } from '@/lib/brokerAi';
describe('identityFromImage', () => {
  it('keeps a plausible name and company domains, and drops noise', () => {
    expect(identityFromImage({ broker: { name: 'Arrive Logistics' }, emails: [{ email: 'ops@mail.arrivelogistics.com' }, { email: 'x@gmail.com' }] })).toMatchObject({ name: 'Arrive Logistics', domains: ['arrivelogistics.com'] });
    expect(identityFromImage({ broker: { name: 'Xq' }, emails: [] })).toBeNull();
  });
});
