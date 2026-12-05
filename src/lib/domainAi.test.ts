import { describe, expect, it } from 'vitest';
import { checkDomainAnswer, misreadOf, withDomainVerdict } from '@/lib/domainAi';
import type { InvoiceOutcome } from '@/lib/batchMonitor';

describe('misreadOf', () => {
  it('accepts letters text recognition mixes up', () => {
    expect(misreadOf('afclagistics.cam', 'afclogistics.com')).toBe(true);
    expect(misreadOf('rislogistics.com', 'rjslogistics.com')).toBe(true);
  });
  it('rejects a real lookalike', () => {
    expect(misreadOf('valuetruck.com', 'valuetruckaz.com')).toBe(false);
    expect(misreadOf('axlelogistics.com', 'afnlogistics.com')).toBe(false);
  });
});

describe('checkDomainAnswer', () => {
  const page = 'Dispatch: ops@afclagistics.cam Phone 555';
  it('keeps a quoted misreading of a system domain', () => {
    const v = checkDomainAnswer({ emails: [{ quote: 'ops@afclagistics.cam', intended: 'afclogistics.com' }] }, page, ['afclogistics.com']);
    expect(v).toEqual({ domain: 'afclogistics.com', seen: 'afclagistics.cam' });
  });
  it('drops a quote that is not on the pages or an intended domain not in the system', () => {
    expect(checkDomainAnswer({ emails: [{ quote: 'ops@afclogistics.com', intended: 'afclogistics.com' }] }, page, ['afclogistics.com'])).toBeNull();
    expect(checkDomainAnswer({ emails: [{ quote: 'ops@afclagistics.cam', intended: 'other.com' }] }, page, ['afclogistics.com'])).toBeNull();
  });
  it('turns the error into a warning only with a verdict', () => {
    const o: InvoiceOutcome = { invoiceNo: '1', broker: 'AFC', level: 'error', kind: 'not_on_rc', message: 'x', compared: true };
    expect(withDomainVerdict(o, { domain: 'a.com', seen: 'a.cam' }).level).toBe('warning');
    expect(withDomainVerdict(o, null)).toMatchObject({ level: 'error', aiChecked: true });
  });
});
