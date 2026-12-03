import { describe, expect, it } from 'vitest';
import type { ReadPage } from '@/lib/batchReading';
import {
  aggregate,
  classifyPage,
  describeProfile,
  emptyProfile,
  isStoredPhrase,
  layoutOf,
  MIN_LEARNED_PAGES,
  normalisePhrase,
  phrasesOf,
  profileFromRows,
  samplesFrom,
  tidyPhrase,
} from '@/lib/rateConProfile';

// Made-up companies, loads and figures only.
const page = (n: number, text: string, file = 'doc.pdf', extra: Partial<ReadPage> = {}): ReadPage => ({
  file,
  page: n,
  lines: text === '' ? [] : text.split('\n'),
  segments: [],
  ...extra,
});
const invoicePage = page(1, 'Invoice\nBill To: Acme Brokerage LLC\nInvoice #: 77\nAmount Due: $1,250.00', '0_invoice.pdf');
const input = (pages: ReadPage[], more: Partial<Parameters<typeof samplesFrom>[0]> = {}) => ({
  pages,
  brokerKey: 'acme brokerage',
  invoicePages: 1,
  billedAmount: 1250,
  portalLoad: '5551234',
  ...more,
});
const kindsOf = (pages: ReadPage[], more = {}) => samplesFrom(input([invoicePage, ...pages], more)).slice(1);

describe('samplesFrom labelling', () => {
  it('the first page is the invoice, from the invoice length', () => {
    const [first] = samplesFrom(input([invoicePage]));
    expect(first).toMatchObject({ kind: 'invoice', signals: ['invoice_pages'], position: 1 });
    const two = samplesFrom(input([invoicePage, page(2, 'Remittance Details'), page(3, 'Carrier Rate Confirmation')], { invoicePages: 2 }));
    expect(two.map((s) => s.kind)).toEqual(['invoice', 'invoice', 'rate_con']);
  });

  it('the billed amount alone makes a rate con', () => {
    const [s] = kindsOf([page(2, 'Charges\nLinehaul: $1,250.00')]);
    expect(s).toMatchObject({ kind: 'rate_con', signals: ['amount'] });
  });

  it('the portal load number alone makes a rate con', () => {
    const [s] = kindsOf([page(2, 'Trip Sheet\nRef: LD-555-1234')]);
    expect(s).toMatchObject({ kind: 'rate_con', signals: ['load'] });
  });

  it('a rate confirmation heading alone makes a rate con', () => {
    const [s] = kindsOf([page(2, 'Carrier Rate Confirmation\nShipper')]);
    expect(s).toMatchObject({ kind: 'rate_con', signals: ['title'] });
  });

  it('a taught page is a rate con', () => {
    const taught = page(2, 'Terms and Conditions\nNotes');
    const [s] = kindsOf([taught], { taught: [taught] });
    expect(s).toMatchObject({ kind: 'rate_con', signals: ['taught'] });
  });

  it('a picture page is a rate con only when its file is named as one', () => {
    const [named, plain] = kindsOf([page(2, '', 'Load_Confirmation_signed.pdf'), page(3, '', 'scan.pdf')]);
    expect(named).toMatchObject({ kind: 'rate_con', signals: ['file_name'], hasText: false, phrases: [] });
    expect(plain).toMatchObject({ kind: 'other', hasText: false });
  });

  it('nothing independent leaves the page other, however late it is', () => {
    const [s] = kindsOf([page(2, 'Terms and Conditions\nBroker: Some Company\nPayment: 30 days')]);
    expect(s).toMatchObject({ kind: 'other', signals: [] });
  });

  it('a delivery heading makes a delivery paper, even with the billed amount on it', () => {
    const [s] = kindsOf([page(2, 'Proof of Delivery\nConsignee\nCharges: $1,250.00')]);
    expect(s).toMatchObject({ kind: 'delivery_paper', signals: ['delivery_heading'] });
  });

  it('a later copy of the invoice is an invoice, not a rate con', () => {
    const copy = page(2, 'Invoice\nBill To: Acme Brokerage LLC\nInvoice #: 77\nTotal: $1,250.00');
    const [s] = kindsOf([copy]);
    expect(s.kind).toBe('invoice');
  });

  it('records position, document pages and text', () => {
    const out = samplesFrom(input([invoicePage, page(1, 'Carrier Rate Confirmation', 'rc_1.pdf'), page(2, 'Notes', 'rc_2.pdf')]));
    expect(out.map((s) => [s.position, s.documentPages, s.hasText])).toEqual([
      [1, 1, true],
      [2, 2, true],
      [3, 2, true],
    ]);
  });
});

describe('phrases', () => {
  it('keeps headings and field labels (not their values)', () => {
    expect(phrasesOf(['Carrier Rate Confirmation', 'Pickup Date: 12/01', 'Load #: 5551234', 'Equipment: Van', 'Shipper'])).toEqual([
      'carrier rate confirmation',
      'pickup date:',
      'load #:',
      'equipment:',
      'shipper',
    ]);
  });

  it('removes anything with digits, emails, money, phone numbers, links or companies', () => {
    for (const bad of ['Pickup 1', 'Email: a@b.com', 'Total $5', 'Phone 555 123 4567', 'www.example.com', 'Blue Road LLC', 'Rate, Ltd']) {
      expect(normalisePhrase(bad, 'long')).toBeNull();
    }
    expect(phrasesOf(['Contact: Sam Hill 555-1234', 'Reply to bob@example.com', 'Rate: $1,250.00', 'Phone Number: (555) 111-2222'])).toEqual([
      'contact:',
      'rate:',
      'phone number:',
    ]);
  });

  it('removes long text and sentences', () => {
    expect(normalisePhrase('This Is Far Too Many Words For A Label', 'long')).toBeNull();
    expect(phrasesOf(['Carrier must deliver the load on time and sign the delivery receipt.', 'Please Sign And Return This Form Today'])).toEqual([]);
    expect(phrasesOf(['Please send the signed copy to dispatch: thank you for your business with us today'])).toEqual([]);
  });

  it('leaves out names of people and places', () => {
    expect(phrasesOf(['John Smith', 'Dayton Ohio', 'Sam Hill: 555'])).toEqual([]);
    expect(phrasesOf(['Dayton, OH Phone: 555'])).toEqual([]);
  });

  it('keeps at most 40 per page, once each', () => {
    const lines = Array.from({ length: 80 }, (_, i) => `${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abcdefghij'[Math.floor(i / 26)]} Rate: x`);
    const lines2 = lines.map((l) => l.replace(/^(\w+) /, (_m, w: string) => `Rate ${w.replace(/./g, 'z')}${'q'.repeat(0)} `)).concat(lines);
    const many = phrasesOf([...lines, ...lines2, 'Rate: a', 'Rate: b']);
    expect(many.length).toBeLessThanOrEqual(40);
    expect(new Set(many).size).toBe(many.length);
    expect(phrasesOf(['Total: 1', 'Total: 2', 'Total'])).toEqual(['total:', 'total']);
  });

  it('only stored-safe phrases are accepted', () => {
    expect(isStoredPhrase('load #:')).toBe(true);
    expect(isStoredPhrase('carrier rate confirmation')).toBe(true);
    expect(isStoredPhrase('load 5551234')).toBe(false);
    expect(isStoredPhrase('a@b')).toBe(false);
    expect(isStoredPhrase('one two three four five')).toBe(false);
  });
});

describe('samplesFrom never keeps page text', () => {
  it('has no line of the page in its output, and nothing but safe phrases', () => {
    const pages = [
      invoicePage,
      page(2, 'Carrier Rate Confirmation\nCarrier: Blue Road Transport LLC\nLoad #: 5551234\nContact: Sam Hill sam@blueroad.example 555-123-4567\nTotal: $1,250.00\nPay within 30 days of receipt'),
      page(3, 'Proof of Delivery\nSigned by: Pat Lee\nSeal Number: 9988'),
    ];
    const out = samplesFrom(input(pages));
    const json = JSON.stringify(out);
    for (const p of pages) {
      for (const line of p.lines) expect(json).not.toContain(line);
    }
    expect(json).not.toMatch(/\d{3}|@|\$|Blue Road|Sam Hill|Pat Lee/);
    for (const s of out) for (const phrase of s.phrases) expect(isStoredPhrase(phrase)).toBe(true);
  });
});

// A small made-up profile: 25 invoices, each with its invoice page, a rate con and a delivery paper.
const rateConLines = (i: number) => [
  i % 5 === 0 ? 'Load Tender' : 'Carrier Rate Confirmation',
  'Carrier: Blue Road Transport LLC',
  `Load #: ${5551000 + i}`,
  'Equipment: Van',
  'Rate Details',
  'Shipper',
  'Consignee',
  'Special Instructions',
  'Total: $1,250.00',
];
const deliveryLines = ['Bill of Lading', 'Shipper', 'Consignee', 'Seal Number: 1234', 'Pieces: 4', 'Signature'];
const invoiceLines = ['Invoice', 'Bill To: Acme Brokerage LLC', 'Invoice #: 77', 'Amount Due: $1,250.00', 'Remit To: Blue Road'];

function learned(count = 25) {
  const all = Array.from({ length: count }, (_, i) =>
    samplesFrom({
      pages: [page(1, invoiceLines.join('\n'), '0_invoice.pdf'), page(2, rateConLines(i).join('\n')), page(3, deliveryLines.join('\n'))],
      brokerKey: i % 2 ? 'acme brokerage' : 'zed freight',
      invoicePages: 1,
      billedAmount: 1250,
      portalLoad: String(5551000 + i),
    })
  );
  return all;
}

describe('aggregate', () => {
  it('adds up pages, text, positions, phrases and layouts without any text', () => {
    const rows = aggregate(learned(1)[0]);
    const stat = (kind: string) => rows.stats.find((s) => s.kind === kind)!;
    expect(stat('rate_con')).toMatchObject({ pages: 1, with_text: 1, invoices: 1, broker_key: 'zed freight' });
    expect(stat('invoice').pages).toBe(1);
    expect(stat('delivery_paper').pages).toBe(1);
    expect(rows.positions.map((p) => [p.kind, p.position, p.pages]).sort()).toEqual([
      ['delivery_paper', 3, 1],
      ['invoice', 1, 1],
      ['rate_con', 2, 1],
    ]);
    expect(rows.phrases.find((p) => p.kind === 'rate_con' && p.phrase === 'carrier:')).toMatchObject({ pages: 1, invoices: 1 });
    expect(rows.layouts).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/\d{4}|\$/);
  });

  it('drops phrases that are not safe, whatever the caller sent', () => {
    const [s] = samplesFrom(input([invoicePage]));
    const rows = aggregate([{ ...s, phrases: ['invoice', 'call 555-1234', 'a@b.com', 'this has far too many words in it'] }]);
    expect(rows.phrases.map((p) => p.phrase)).toEqual(['invoice']);
  });

  it('keeps pages that were unsure out of the wording counts', () => {
    const [s] = kindsOf([page(2, 'Terms and Conditions\nNotes')]);
    const rows = aggregate([s]);
    expect(rows.stats).toHaveLength(1);
    expect(rows.phrases).toHaveLength(0);
  });

  it('gives pages that open the same way the same layout', () => {
    expect(layoutOf(['a rate', 'b rate', 'c rate'])).toBe(layoutOf(['c rate', 'a rate', 'b rate']));
    expect(layoutOf(['a rate', 'b rate'])).toBeNull();
  });

  it('counts a scan as a page without text', () => {
    const scan = kindsOf([page(2, '', 'Rate_Con_scan.pdf')]);
    const profile = profileFromRows(aggregate(scan));
    expect(profile.kinds.rate_con).toEqual({ pages: 1, withText: 0, invoices: 1 });
  });
});

const profile = () => profileFromRows(aggregateAll(learned()));
function aggregateAll(invoices: ReturnType<typeof learned>) {
  const rows = invoices.map(aggregate);
  // One row per kind, broker and phrase: the same shape the database holds after adding every invoice.
  const sum = <T extends object>(list: T[][], key: (r: T) => string, add: (a: T, b: T) => void) => {
    const by = new Map<string, T>();
    for (const r of list.flat()) {
      const have = by.get(key(r));
      if (have) add(have, r);
      else by.set(key(r), { ...r });
    }
    return [...by.values()];
  };
  return {
    stats: sum(rows.map((r) => r.stats), (r) => `${r.kind}|${r.broker_key}`, (a, b) => {
      a.pages += b.pages;
      a.with_text += b.with_text;
      a.invoices += b.invoices;
    }),
    phrases: sum(rows.map((r) => r.phrases), (r) => `${r.kind}|${r.broker_key}|${r.phrase}`, (a, b) => {
      a.pages += b.pages;
      a.invoices += b.invoices;
    }),
    positions: sum(rows.map((r) => r.positions), (r) => `${r.kind}|${r.position}`, (a, b) => {
      a.pages += b.pages;
    }),
    layouts: sum(rows.map((r) => r.layouts), (r) => `${r.broker_key}|${r.layout}`, (a, b) => {
      a.invoices += b.invoices;
    }),
  };
}

describe('classifyPage', () => {
  const p = profile();

  it('tells a rate con from a delivery paper and an invoice', () => {
    const rate = classifyPage({ lines: ['Carrier Rate Confirmation', 'Carrier: Some Other LLC', 'Equipment: Reefer', 'Rate Details', 'Special Instructions'] }, p);
    expect(rate.kind).toBe('rate_con');
    expect(rate.enough).toBe(true);
    expect(rate.confidence).toBeGreaterThan(0.8);
    expect(rate.why.length).toBeGreaterThan(0);

    expect(classifyPage({ lines: ['Bill of Lading', 'Seal Number: 55', 'Pieces: 9', 'Signature'] }, p).kind).toBe('delivery_paper');
    expect(classifyPage({ lines: ['Invoice', 'Bill To: Other Brokerage', 'Invoice #: 9', 'Remit To: X'] }, p).kind).toBe('invoice');
  });

  it('leaves a page with wording it never saw as other', () => {
    const odd = classifyPage({ lines: ['Zebra Stripes', 'Mystery: yes'] }, p);
    expect(odd.kind).toBe('other');
    expect(odd.enough).toBe(true);
    expect(classifyPage({ lines: [] }, p).kind).toBe('other');
  });

  it('says there is not enough learned when the profile is small', () => {
    const small = profileFromRows(aggregateAll(learned(MIN_LEARNED_PAGES - 1)));
    const guess = classifyPage({ lines: ['Carrier Rate Confirmation', 'Carrier: X'] }, small);
    expect(guess).toMatchObject({ kind: 'other', confidence: 0, enough: false });
    expect(guess.why[0]).toMatch(/not enough learned/i);
    expect(classifyPage({ lines: ['Carrier Rate Confirmation'] }, emptyProfile()).enough).toBe(false);
  });
});

describe('describeProfile', () => {
  it('says in plain words what a rate con usually has', () => {
    const summary = describeProfile(profile());
    expect(summary.enough).toBe(true);
    expect(summary.rateCons).toBe(25);
    expect(summary.usualPosition).toBe(2);
    expect(summary.scanShare).toBe(0);
    expect(summary.fields.map((f) => f.phrase)).toContain('carrier:');
    expect(summary.headings.map((h) => h.phrase)).toContain('rate details');
    expect(summary.brokers.map((b) => b.brokerKey).sort()).toEqual(['acme brokerage', 'zed freight']);
    expect(summary.brokers.every((b) => b.layouts >= 1)).toBe(true);
    const text = summary.sentences.join(' ');
    expect(text).toMatch(/not by AI/);
    expect(text).toMatch(/"carrier"/);
    expect(text).toMatch(/page 2 of the packet/);
  });

  it('says nothing has been learned from an empty profile', () => {
    const summary = describeProfile(emptyProfile());
    expect(summary.enough).toBe(false);
    expect(summary.sentences).toEqual(['Nothing has been learned yet.']);
  });
});

describe('names next to a heading word', () => {
  it.each([
    'contact branham hewes',
    'contact goramp',
    'driver bojan',
    'republic services',
    'sysco food service',
    'shipper floor & decor',
    'loves truck sol locust',
    'gastonia service consumer goods',
  ])('does not keep "%s"', (phrase) => {
    expect(normalisePhrase(phrase)).toBeNull();
    expect(isStoredPhrase(phrase)).toBe(false);
  });

  it.each([
    'contact phone',
    'driver name',
    'carrier freight pay',
    'total carrier pay',
    'handling unit pieces',
    'all in rate',
    'pickup date & time',
    'rxo requirements',
    'special reqs',
  ])('keeps "%s"', (phrase) => {
    expect(normalisePhrase(phrase)).toBe(phrase);
    expect(isStoredPhrase(phrase)).toBe(true);
  });

  it('gives the same layout to pages whose only difference is a contact name', () => {
    const page = (name: string) => phrasesOf(['Load Confirmation', 'Carrier Rate Confirmation', `Contact ${name}`, 'Pickup', 'Delivery', 'Special Instructions']);
    expect(layoutOf(page('Sam Smith'))).toBe(layoutOf(page('Ann Lee')));
  });
});

describe('phrases from a scanned rate con, tidied', () => {
  it('mends scan typos and joins them to the real wording', () => {
    expect(tidyPhrase('fhone:')).toBe('phone:');
    expect(tidyPhrase('carrier sighature pickup date')).toBe('carrier signature pickup date');
    expect(tidyPhrase('order informa')).toBe('order information');
    expect(tidyPhrase('dll of lading number:')).toBe('bill of lading number:');
    expect(tidyPhrase('#of handling')).toBe('# of handling');
  });

  it('leaves out links, words run together and names', () => {
    expect(tidyPhrase('https:')).toBeNull();
    expect(tidyPhrase('seal railernumber:')).toBeNull();
    expect(tidyPhrase('shippercounted:')).toBeNull();
    // A shipper's name is not a heading.
    expect(tidyPhrase('thred up')).toBeNull();
    // The broker's name beside a field word.
    expect(tidyPhrase('hunt order number:', ['J B Hunt'])).toBeNull();
    expect(tidyPhrase('hunt order number:')).toBe('hunt order number:');
  });

  it('keeps ordinary labels', () => {
    for (const p of ['load number:', 'carrier name:', 'shipper id:', 'power only shipment:', 'package unit', 'grand total']) expect(tidyPhrase(p)).toBe(p);
  });

  it('is applied to what was saved before, merging a typo into the real wording', () => {
    const rows = {
      stats: [],
      positions: [],
      layouts: [],
      phrases: [
        { kind: 'rate_con' as const, broker_key: 'jb hunt', phrase: 'phone:', pages: 5, invoices: 5 },
        { kind: 'rate_con' as const, broker_key: 'jb hunt', phrase: 'fhone:', pages: 1, invoices: 1 },
        { kind: 'rate_con' as const, broker_key: 'jb hunt', phrase: 'thred up', pages: 11, invoices: 10 },
        { kind: 'rate_con' as const, broker_key: 'jb hunt', phrase: 'hunt order number:', pages: 1, invoices: 1 },
      ],
    };
    const profile = profileFromRows(rows);
    expect(profile.phrases.rate_con).toEqual({ 'phone:': { pages: 6, invoices: 6, brokers: 1 } });
  });
});

describe('a bill of lading inside a rate con packet', () => {
  const page = (lines: string[]) => ({ file: 'a.pdf', page: 1, lines, segments: [], document: 'a.pdf' }) as never;
  it('is a delivery paper even without a heading, because it has the fields of one', () => {
    const rc = ['Load Confirmation', 'Load Number: 5566778', 'Pickup: Springfield, ST', 'Rate: $1,000.00'];
    const bol = ['Load Number: 5566778', 'Bill of Lading Number: 123', 'Seal Number: 55', 'Pro Number: 77', 'Shipper Signature Date', 'Carrier Signature Pickup Date', 'SCAC: ABCD'];
    const samples = samplesFrom({ pages: [page(['Invoice #1', 'Bill To: Acme']), page(rc), page(bol)], brokerKey: 'jb hunt', invoicePages: 1, billedAmount: 1000, portalLoad: '5566778' });
    expect(samples.map((s) => s.kind)).toEqual(['invoice', 'rate_con', 'delivery_paper']);
  });
});
