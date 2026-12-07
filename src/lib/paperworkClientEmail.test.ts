import { describe, expect, it } from 'vitest';
import { mailtoAddresses, noteFor, paperworkEmailHtml, paperworkEmailText, paperworkRows } from './paperworkClientEmail';

const inv = (over = {}) => ({ invoiceNo: '10476', broker: 'RXO <CAP>', balance: 1600, days: 46, category: 'paperwork', summary: 'The broker needs the complete POD.', next: '', ...over });

describe('paperwork email to the client', () => {
  it('keeps only paperwork invoices and prefers what is needed next', () => {
    const rows = paperworkRows([inv(), inv({ invoiceNo: '1', category: 'claim' }), inv({ invoiceNo: '2', next: 'Send signed BOL' })]);
    expect(rows.map((r) => r.invoiceNo)).toEqual(['10476', '2']);
    expect(rows[1].note).toBe('Missing POD and BOL');
  });
  it('builds a table and escapes the text', () => {
    const rows = paperworkRows([inv()]);
    expect(paperworkEmailHtml(rows)).toContain('RXO &lt;CAP&gt;');
    expect(paperworkEmailText(rows)).toContain('10476 | RXO <CAP> | $1,600 | 46 days | Missing POD');
  });
  it('lists only valid addresses', () => {
    expect(mailtoAddresses('a@x.com; b@y.com, bad ;')).toBe('a@x.com,b@y.com');
    expect(mailtoAddresses(null)).toBe('');
  });
});

describe('the note on each invoice', () => {
  it('names the actual issue, not who follows up', () => {
    expect(noteFor('The payment is pending due to missing POD documentation. The carrier has been informed and is expected to send the required paperwork soon.', 'Follow up with carrier.')).toBe('Missing POD');
    expect(noteFor('The payment is delayed due to missing BOL documentation for the load. The carrier has been repeatedly followed up with.', 'Follow up with carrier.')).toBe('Missing BOL');
    expect(noteFor("The payment is delayed due to missing receiver's signature on the POD.", 'Follow up with carrier.')).toBe("Receiver's signature missing on POD");
  });
  it('keeps the amount of a revised invoice', () => {
    expect(noteFor('A revised invoice is needed due to a rate change', 'Please advise if we can send a revised invoice for $1500 to the broker.')).toBe('Revised invoice needed ($1500)');
  });
  it('falls back to the first sentence that is not follow-up talk', () => {
    expect(noteFor('Broker flagged the load for review. The carrier has been informed.', '')).toBe('Broker flagged the load for review.');
    expect(noteFor('', '')).toBe('');
  });
});

describe('the exact issue with its reference', () => {
  it('uses what the AI says is missing, with the reference numbers', () => {
    const rows = paperworkRows([inv({ summary: 'Missing POD.', missing: 'POD ref #074315932' })]);
    expect(rows[0].note).toBe('POD ref #074315932');
  });
  it('keeps a reference found in older notes', () => {
    expect(noteFor('The payment is held: missing POD for ref #074315932. Carrier is understaffed.', '')).toBe('Missing POD (ref #074315932)');
  });
});
