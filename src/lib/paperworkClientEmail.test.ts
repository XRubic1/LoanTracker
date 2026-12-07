import { describe, expect, it } from 'vitest';
import { mailtoAddresses, noteFor, paperworkEmailHtml, paperworkEmailText, paperworkRows } from './paperworkClientEmail';

const inv = (over = {}) => ({ invoiceNo: '10476', broker: 'RXO <CAP>', balance: 1600, days: 46, category: 'paperwork', summary: 'The broker needs the complete POD.', next: '', ...over });

describe('paperwork email to the client', () => {
  it('keeps only paperwork invoices and prefers what is needed next', () => {
    const rows = paperworkRows([inv(), inv({ invoiceNo: '1', category: 'claim' }), inv({ invoiceNo: '2', next: 'Send signed BOL' })]);
    expect(rows.map((r) => r.invoiceNo)).toEqual(['10476', '2']);
    expect(rows[1].note).toBe('The broker needs the complete POD. Send signed BOL.');
  });
  it('builds a table and escapes the text', () => {
    const rows = paperworkRows([inv()]);
    expect(paperworkEmailHtml(rows)).toContain('RXO &lt;CAP&gt;');
    expect(paperworkEmailText(rows)).toContain('10476 | RXO <CAP> | $1,600 | 46 days | The broker needs the complete POD.');
  });
  it('lists only valid addresses', () => {
    expect(mailtoAddresses('a@x.com; b@y.com, bad ;')).toBe('a@x.com,b@y.com');
    expect(mailtoAddresses(null)).toBe('');
  });
});

describe('the note on each invoice', () => {
  it('gives the reason and then what to do', () => {
    expect(noteFor('A revised invoice is needed due to a rate change', 'Please advise if we can send a revised invoice for $1500 to the broker.')).toBe(
      'A revised invoice is needed due to a rate change. Please advise if we can send a revised invoice for $1500 to the broker.',
    );
  });
  it('does not repeat itself, and uses whichever one there is', () => {
    expect(noteFor('The broker needs the complete POD.', 'Send the complete POD')).toBe('The broker needs the complete POD.');
    expect(noteFor('', 'Send the signed BOL')).toBe('Send the signed BOL.');
  });
});
