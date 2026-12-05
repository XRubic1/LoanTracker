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
  it('is red when the rate con names another company', () => {
    const other = checkIdentity({ broker: { name: 'Echo Global Logistics', quote: 'Broker: Echo Global Logistics' }, emails: [] }, 'Broker: Echo Global Logistics')!;
    expect(applyIdentity(base, other, ['pgttrucking.com'])).toMatchObject({ level: 'error', kind: 'other_company' });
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
