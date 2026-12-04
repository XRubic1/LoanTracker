import { describe, expect, it } from 'vitest';
import { clientEmailHtml, clientEmailText, emailRows, type EmailCause } from './reserveClientEmail';

const cause = (over: Partial<EmailCause>): EmailCause => ({
  invNo: '1220', invoiceKey: 7, loadNo: '568', broker: 'C.H. ROBINSON', total: -6467.29,
  entries: [{ activity: 'C/B', description: '' }], notes: [{}], summary: 'Due to incomplete paperwork.', aiRead: true, ...over,
});

describe('client email', () => {
  it('writes kind, amount and what the notes say', () => {
    const [r] = emailRows([cause({})]);
    expect(r).toEqual({ inv: '1220', load: '568', broker: 'C.H. ROBINSON', note: 'Charge back $6,467.29. Due to incomplete paperwork.' });
  });
  it('prefers the reason the notes give over the summary', () => {
    const [r] = emailRows([cause({ reason: 'Broker deducted $6,467.29: delivered late to the wrong location.' })]);
    expect(r.note).toBe('Charge back $6,467.29. Broker deducted $6,467.29: delivered late to the wrong location.');
  });
  it('leaves out a summary that is not from the notes', () => {
    expect(emailRows([cause({ notes: [], summary: 'There are no notes on this invoice.' })])[0].note).toBe('Charge back $6,467.29');
  });
  it('builds the letter with the negative balance and a table', () => {
    const rows = emailRows([cause({})]);
    expect(clientEmailHtml(-1246.37, rows)).toContain('(-$1,246.37)');
    expect(clientEmailHtml(-1246.37, rows)).toContain('<table');
    expect(clientEmailText(-1246.37, rows)).toContain('1220 | 568 | C.H. ROBINSON');
  });
});
