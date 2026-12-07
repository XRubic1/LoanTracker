import { describe, expect, it } from 'vitest';
import {
  agingBuckets,
  bucketOf,
  brokerKey,
  daysWithoutReply,
  emptyReading,
  evaluateInvoice,
  groupFindings,
  groundBullets,
  plainBullets,
  summaryFacts,
  exposureOf,
  groundReading,
  mergeFindings,
  moneyIn,
  needsAction,
  notesFingerprint,
  rollupBrokers,
  rollupClient,
  sortByUrgency,
  summarizeDay,
  type Finding,
  type NoteRow,
  type OpenInvoiceRow,
  type Reading,
  type StoredFinding,
} from './clientDaily';

const TODAY = '2026-12-07';
const back = (days: number) => new Date(Date.parse(TODAY + 'T00:00:00Z') - days * 86_400_000).toISOString().slice(0, 10);

const inv = (days: number, over: Partial<OpenInvoiceRow> = {}): OpenInvoiceRow => ({
  invoiceKey: 1,
  invoiceNo: 'A1',
  broker: 'Adams Express LLC',
  amount: 1000,
  balance: 1000,
  date: back(days),
  days,
  ...over,
});

const reading = (over: Partial<Reading> = {}): Reading => ({ ...emptyReading(false), ...over });

describe('aging buckets', () => {
  it('puts days into 0-30, 31-60, 61-79 and 80+', () => {
    expect([0, 30, 31, 60, 61, 79, 80, 200].map(bucketOf)).toEqual(['d0_30', 'd0_30', 'd31_60', 'd31_60', 'd61_79', 'd61_79', 'd80_plus', 'd80_plus']);
  });
  it('adds counts and balances per bucket', () => {
    const b = agingBuckets([
      { days: 5, balance: 100.1 },
      { days: 10, balance: 50.2 },
      { days: 85, balance: 900 },
    ]);
    expect(b.d0_30).toEqual({ n: 2, amount: 150.3 });
    expect(b.d80_plus).toEqual({ n: 1, amount: 900 });
    expect(b.d31_60.n).toBe(0);
  });
});

describe('broker key', () => {
  it('ignores case, punctuation and LLC / Inc', () => {
    expect(brokerKey('Adams Express, LLC')).toBe(brokerKey('ADAMS EXPRESS'));
    expect(brokerKey('C.H. Robinson Inc.')).toBe('c h robinson');
  });
});

describe('grounding the AI', () => {
  const notes: NoteRow[] = [
    { date: '2026-11-01', note: 'Broker deducted $450.00 for shortage claim on pallets', response: '' },
    { date: '2026-11-10', note: 'Called carrier, left voicemail', response: '' },
  ];
  it('keeps an issue whose quote is in the notes and whose amount is in the quote', () => {
    const r = groundReading(
      { issues: [{ kind: 'claim', amount: 450, text: 'Shortage claim', quote: 'deducted $450.00 for shortage claim' }] },
      notes
    );
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0].amount).toBe(450);
  });
  it('drops an issue whose quote is not in the notes', () => {
    const r = groundReading({ issues: [{ kind: 'claim', amount: 900, text: 'x', quote: 'driver crashed the truck into a wall' }] }, notes);
    expect(r.issues).toHaveLength(0);
  });
  it('drops an amount that is not written in the quote but keeps the issue', () => {
    const r = groundReading({ issues: [{ kind: 'claim', amount: 999, text: 'x', quote: 'deducted $450.00 for shortage claim' }] }, notes);
    expect(r.issues[0].amount).toBeNull();
  });
  it('drops unknown kinds, dates that are not note dates, and unbacked payment info', () => {
    const r = groundReading(
      {
        issues: [{ kind: 'fraud', quote: 'deducted $450.00 for shortage claim' }],
        contacts: ['2026-11-10', '2026-10-01'],
        responses: ['2026-12-31'],
        contactQuote: 'called carrier, left voicemail',
        payment: { info: true, payDate: '2026-12-15', quote: 'will pay on the fifteenth' },
      },
      notes
    );
    expect(r.issues).toHaveLength(0);
    expect(r.contacts).toEqual(['2026-11-10']);
    expect(r.responses).toEqual([]);
    expect(r.contactQuote).toBe('called carrier, left voicemail');
    expect(r.payment.info).toBe(false);
  });
  it('does not call slow payment a chargeback risk', () => {
    const slow: NoteRow[] = [{ date: '2026-11-01', note: 'Payment is overdue, ps over 40 days', response: '' }];
    expect(groundReading({ issues: [{ kind: 'chargeback_risk', amount: null, text: 'x', quote: 'ps over 40 days' }] }, slow).issues).toHaveLength(0);
    const real: NoteRow[] = [{ date: '2026-11-01', note: 'Broker disputes the delivery time', response: '' }];
    expect(groundReading({ issues: [{ kind: 'chargeback_risk', amount: null, text: 'x', quote: 'disputes the delivery time' }] }, real).issues).toHaveLength(1);
  });
  it('reads dollar figures with commas', () => {
    expect(moneyIn('short paid $1,250.50 and $75')).toEqual([1250.5, 75]);
  });
});

describe('days without a reply', () => {
  it('counts from the first contact after the last reply', () => {
    const r = reading({ contacts: ['2026-11-01', '2026-11-20', '2026-12-01'], responses: ['2026-11-10'] });
    expect(daysWithoutReply(r, TODAY)).toBe(17);
  });
  it('is null when the carrier answered after the last contact or was never contacted', () => {
    expect(daysWithoutReply(reading({ contacts: ['2026-11-01'], responses: ['2026-11-05'] }), TODAY)).toBeNull();
    expect(daysWithoutReply(reading(), TODAY)).toBeNull();
    expect(daysWithoutReply(null, TODAY)).toBeNull();
  });
});

describe('evaluateInvoice', () => {
  const kinds = (f: Finding[]) => f.map((x) => x.kind).sort();

  it('flags A/E when the carrier was contacted more than 14 days ago with no reply', () => {
    const f = evaluateInvoice(inv(40), reading({ contacts: [back(15)], contactQuote: 'left voicemail' }), TODAY);
    expect(kinds(f)).toEqual(['ae_assist']);
    expect(f[0].severity).toBe('medium');
    expect(f[0].text).toContain('15 days');
  });
  it('does not flag A/E at exactly 14 days', () => {
    expect(evaluateInvoice(inv(40), reading({ contacts: [back(14)] }), TODAY)).toEqual([]);
  });
  it('flags A/E for an invoice over 60 days with no carrier response, high', () => {
    const f = evaluateInvoice(inv(61, { amount: 500, balance: 400 }), reading({ responses: [] }), TODAY);
    expect(f.find((x) => x.kind === 'ae_assist')?.severity).toBe('high');
  });
  it('does not flag A/E at 60 days, or when the carrier has responded', () => {
    expect(kinds(evaluateInvoice(inv(60, { balance: 400 }), reading(), TODAY))).toEqual([]);
    expect(kinds(evaluateInvoice(inv(70, { balance: 400 }), reading({ responses: [back(30)] }), TODAY))).toEqual([]);
  });
  it('flags no payment info from 61 days, rising to high near 80', () => {
    const sev = (d: number) => evaluateInvoice(inv(d), reading({ responses: [back(1)] }), TODAY).find((x) => x.kind === 'no_payment')?.severity;
    expect(sev(60)).toBeUndefined();
    expect(sev(61)).toBe('low');
    expect(sev(70)).toBe('medium');
    expect(sev(75)).toBe('high');
    expect(sev(82)).toBe('high');
  });
  it('treats a partial payment or a payment in the notes as payment information', () => {
    expect(kinds(evaluateInvoice(inv(75, { balance: 600 }), reading({ responses: [back(1)] }), TODAY))).toEqual([]);
    const paying = reading({ responses: [back(1)], payment: { info: true, date: '2026-12-15', quote: 'scheduled for 12/15' } });
    expect(kinds(evaluateInvoice(inv(75), paying, TODAY))).toEqual([]);
  });
  it('estimates a claim from the notes, or caps it at the balance when no amount is written', () => {
    const withAmount = evaluateInvoice(inv(30), reading({ issues: [{ kind: 'claim', amount: 450, text: 'Shortage', quote: 'shortage 450' }] }), TODAY)[0];
    expect(withAmount).toMatchObject({ kind: 'claim', severity: 'high', amount: 450, amountBasis: 'notes' });
    const without = evaluateInvoice(inv(30), reading({ issues: [{ kind: 'claim', amount: null, text: 'Damage', quote: 'damage claim' }] }), TODAY)[0];
    expect(without).toMatchObject({ amount: 1000, amountBasis: 'balance' });
  });
  it('gives paperwork no amount and raises it after 60 days', () => {
    const f = (d: number) => evaluateInvoice(inv(d), reading({ responses: [back(1)], issues: [{ kind: 'paperwork', amount: null, text: 'POD missing', quote: 'pod missing' }] }), TODAY).find((x) => x.kind === 'paperwork');
    expect(f(30)).toMatchObject({ severity: 'medium', amount: null, amountBasis: null });
    expect(f(65)?.severity).toBe('high');
  });
  it('still ages an invoice whose notes were not read, but never says the carrier did not answer', () => {
    expect(kinds(evaluateInvoice(inv(90), null, TODAY))).toEqual(['no_payment']);
    expect(evaluateInvoice(inv(10), null, TODAY)).toEqual([]);
  });
});

describe('exposure and the day summary', () => {
  const f = (kind: Finding['kind'], over: Partial<Finding> = {}): Finding => ({
    invoiceKey: 1,
    invoiceNo: 'A1',
    broker: 'B',
    kind,
    severity: 'high',
    amount: null,
    amountBasis: null,
    balance: 1000,
    days: 30,
    text: '',
    quote: '',
    ...over,
  });

  it('counts an invoice once, at its most serious', () => {
    const e = exposureOf([f('claim', { amount: 300 }), f('no_payment', { days: 90 }), f('chargeback', { invoiceKey: 2, amount: null, balance: 700 })]);
    expect(e).toEqual({ claims: 1000, risk: 0 });
  });
  it('counts only no-payment invoices that are 80 days or older as risk', () => {
    expect(exposureOf([f('no_payment', { days: 79 })]).risk).toBe(0);
    expect(exposureOf([f('no_payment', { days: 80 })]).risk).toBe(1000);
  });
  it('says the account could go negative when exposure is more than the reserve', () => {
    const open = [inv(85), inv(10, { invoiceKey: 2, balance: 200 })];
    const day = summarizeDay(open, [f('no_payment', { days: 85 })], 600);
    expect(day.exposure).toBe(1000);
    expect(day.projectedReserve).toBe(-400);
    expect(day.negativeRisk).toBe(true);
    expect(day.openAmount).toBe(1200);
    expect(day.buckets.d80_plus.n).toBe(1);
    expect(summarizeDay(open, [], null).negativeRisk).toBeNull();
  });
});

describe('keeping findings across days', () => {
  const current = (over: Partial<Finding> = {}): Finding => ({
    invoiceKey: 1,
    invoiceNo: 'A1',
    broker: 'Adams',
    kind: 'claim',
    severity: 'high',
    amount: 450,
    amountBasis: 'notes',
    balance: 1000,
    days: 40,
    text: 'Shortage',
    quote: 'q',
    ...over,
  });
  const stored = (over: Partial<StoredFinding> = {}): StoredFinding => ({
    ...current(),
    accountId: 1,
    status: 'open',
    firstSeen: '2026-12-01',
    lastSeen: '2026-12-06',
    resolvedOn: null,
    resolveReason: null,
    peakDays: 39,
    reopened: 0,
    ...over,
  });

  it('keeps first seen and moves last seen and peak days', () => {
    const [m] = mergeFindings(1, [stored()], [current({ days: 40 })], TODAY, new Set([1]), new Set([1]));
    expect(m).toMatchObject({ status: 'open', firstSeen: '2026-12-01', lastSeen: TODAY, peakDays: 40 });
  });
  it('is the same finding when run twice the same day', () => {
    const once = mergeFindings(1, [], [current()], TODAY, new Set([1]), new Set([1]));
    const twice = mergeFindings(1, once, [current()], TODAY, new Set([1]), new Set([1]));
    expect(twice).toHaveLength(1);
    expect(twice[0].firstSeen).toBe(TODAY);
  });
  it('resolves as paid or closed when the invoice is no longer open', () => {
    const [m] = mergeFindings(1, [stored()], [], TODAY, new Set(), new Set());
    expect(m).toMatchObject({ status: 'resolved', resolvedOn: TODAY, resolveReason: 'paid_or_closed' });
  });
  it('resolves as cleared when the notes were checked and the problem is gone', () => {
    const [m] = mergeFindings(1, [stored()], [], TODAY, new Set([1]), new Set([1]));
    expect(m).toMatchObject({ status: 'resolved', resolveReason: 'cleared' });
  });
  it('keeps a finding open when the notes could not be read today', () => {
    expect(mergeFindings(1, [stored()], [], TODAY, new Set([1]), new Set())).toEqual([]);
  });
  it('reopens a resolved finding that comes back and counts it', () => {
    const [m] = mergeFindings(1, [stored({ status: 'resolved', resolvedOn: '2026-12-03', resolveReason: 'cleared' })], [current()], TODAY, new Set([1]), new Set([1]));
    expect(m).toMatchObject({ status: 'open', reopened: 1, resolvedOn: null, firstSeen: '2026-12-01' });
  });
  it('leaves already resolved findings alone', () => {
    expect(mergeFindings(1, [stored({ status: 'resolved' })], [], TODAY, new Set(), new Set())).toEqual([]);
  });
});

describe('urgency order', () => {
  it('puts high first, then the bigger amount, then the older invoice', () => {
    const rows = [
      { id: 'a', severity: 'medium' as const, amount: 9000, balance: 9000, days: 99 },
      { id: 'b', severity: 'high' as const, amount: 100, balance: 500, days: 10 },
      { id: 'c', severity: 'high' as const, amount: null, balance: 800, days: 5 },
      { id: 'd', severity: 'high' as const, amount: 800, balance: 800, days: 50 },
    ];
    expect(sortByUrgency(rows).map((r) => r.id)).toEqual(['d', 'c', 'b', 'a']);
  });
  it('needs action: high ones and every A/E', () => {
    const rows = [
      { severity: 'high' as const, kind: 'claim' as const },
      { severity: 'medium' as const, kind: 'ae_assist' as const },
      { severity: 'medium' as const, kind: 'paperwork' as const },
    ];
    expect(needsAction(rows)).toHaveLength(2);
  });
});

describe('rollups', () => {
  const sf = (kind: StoredFinding['kind'], over: Partial<StoredFinding> = {}): StoredFinding => ({
    accountId: 1,
    invoiceKey: Math.floor(Math.random() * 1e9),
    invoiceNo: 'x',
    broker: 'Adams Express LLC',
    kind,
    severity: 'high',
    amount: null,
    amountBasis: null,
    balance: 1000,
    days: 70,
    text: '',
    quote: '',
    status: 'open',
    firstSeen: '2026-11-20',
    lastSeen: TODAY,
    resolvedOn: null,
    resolveReason: null,
    peakDays: 70,
    reopened: 0,
    ...over,
  });

  it('flags a broker that has claims with this client and is delaying payment now', () => {
    const [b] = rollupBrokers(
      [
        sf('claim', { amount: 300, status: 'resolved', firstSeen: '2026-09-01', lastSeen: '2026-09-20' }),
        sf('claim', { amount: 450 }),
        sf('no_payment', { days: 66 }),
        sf('no_payment', { days: 83 }),
      ],
      [inv(66, { invoiceKey: 10, broker: 'ADAMS EXPRESS' }), inv(83, { invoiceKey: 11, broker: 'Adams Express LLC' })]
    );
    expect(b.claimsTotal).toBe(2);
    expect(b.claimsOpen).toBe(1);
    expect(b.claimsOpenAmount).toBe(450);
    expect(b.noPaymentOpen).toBe(2);
    expect(b.oldestDays).toBe(83);
    expect(b.firstFlagged).toBe('2026-09-01');
    expect(b.flags.map((f) => f.code)).toEqual(['delaying_payments', 'has_claims']);
    expect(b.flags[0].text).toBe('Delaying payment: 2 invoices over 60 days, oldest 83');
  });
  it('does not call a broker slow for one invoice at 66 days', () => {
    const [b] = rollupBrokers([sf('no_payment', { days: 66 })], [inv(66)]);
    expect(b.flags).toEqual([]);
  });
  it('lists a broker that only has open invoices', () => {
    expect(rollupBrokers([], [inv(5, { broker: 'Zed Logistics' })])[0]).toMatchObject({ broker: 'Zed Logistics', openInvoices: 1, flags: [] });
  });
  it('flags a client with many paperwork problems and how old those invoices got', () => {
    const c = rollupClient([sf('paperwork', { peakDays: 62 }), sf('paperwork', { peakDays: 70 }), sf('paperwork', { peakDays: 81 })], 40);
    expect(c.paperworkTotal).toBe(3);
    expect(c.paperworkAvgDays).toBe(71);
    expect(c.paperworkMaxDays).toBe(81);
    expect(c.flags[0]).toMatchObject({ code: 'paperwork_issues', count: 3 });
    expect(c.flags[0].text).toBe('Paperwork problems on 3 invoices, they ran 71 days on average');
  });
  it('counts invoices that went over 60 and over 80 days once each', () => {
    const c = rollupClient([sf('no_payment', { invoiceKey: 1, peakDays: 85 }), sf('no_payment', { invoiceKey: 2, peakDays: 64 })], 10);
    expect(c.over60Total).toBe(2);
    expect(c.over80Total).toBe(1);
  });
});

describe('notes fingerprint', () => {
  it('changes when a note is added or edited', () => {
    const a: NoteRow[] = [{ date: '2026-11-01', note: 'called', response: '' }];
    expect(notesFingerprint(a)).toBe(notesFingerprint([...a]));
    expect(notesFingerprint(a)).not.toBe(notesFingerprint([...a, { date: '2026-11-02', note: 'again', response: '' }]));
    expect(notesFingerprint(a)).not.toBe(notesFingerprint([{ ...a[0], note: 'called back' }]));
  });
});

describe('grouping for the page', () => {
  const row = (invoice_no: string, over: Record<string, unknown> = {}) => ({
    kind: 'claim' as const,
    severity: 'high' as const,
    broker: 'American Transport Group, LLC',
    est_amount: 14000,
    days: 50,
    quote: 'the customer filed a claim for around $14,000',
    invoice_no,
    ...over,
  });
  it('makes one line per kind per broker and counts the same note once', () => {
    const g = groupFindings([row('1', { days: 81 }), row('2'), row('3'), row('9', { kind: 'ae_assist', est_amount: null, quote: '' })]);
    expect(g).toHaveLength(2);
    expect(g[0]).toMatchObject({ kind: 'claim', amount: 14000, days: 81 });
    expect(g[0].items).toHaveLength(3);
    expect(g[1].amount).toBeNull();
  });
  it('adds up different claims at the same broker', () => {
    expect(groupFindings([row('1'), row('2', { quote: 'another load, shortage of $500', est_amount: 500 })])[0].amount).toBe(14500);
  });
  it('counts the same copied note once in the day exposure too', () => {
    const f = (k: number) => ({ invoiceKey: k, kind: 'claim' as const, amount: 14000, balance: 3000, days: 50, broker: 'ATG LLC', quote: 'the customer filed a claim for around $14,000' });
    expect(exposureOf([f(1), f(2), f(3)]).claims).toBe(14000);
  });
});

describe('the daily summary lines', () => {
  const day = summarizeDay([inv(85, { balance: 1000 })], [{ invoiceKey: 1, invoiceNo: 'A1', broker: 'Zed', kind: 'no_payment', severity: 'high', amount: 1000, amountBasis: 'balance', balance: 1000, days: 85, text: '85 days, past 80, no payment info', quote: '' }], 600);
  const facts = summaryFacts(day, []);
  it('keeps a line whose numbers are in the facts and drops one that invents a number', () => {
    const got = groundBullets({ bullets: [{ text: '1 invoice past 80 days, $1,000', kind: 'no_payment' }, { text: 'Claim of $9,999 pending', kind: 'claim' }, { text: '', kind: null }] }, facts);
    expect(got).toEqual([{ text: '1 invoice past 80 days, $1,000', kind: 'no_payment' }]);
  });
  it('allows small counts and ignores unknown kinds', () => {
    expect(groundBullets({ bullets: [{ text: 'Call 3 carriers', kind: 'bogus' }] }, facts)).toEqual([{ text: 'Call 3 carriers', kind: null }]);
  });
  it('writes plain lines from the numbers when the AI is off', () => {
    expect(plainBullets(day).map((b) => b.text)).toEqual(['1 invoice past 80 days, $1,000', 'Reserve could go negative: -$400']);
  });
});

describe('a later will-pay note settles an earlier claim', () => {
  const notes: NoteRow[] = [
    { date: '2026-11-06', note: 'Tipped pallets so the shipment will need to be cleared of a claim before we can release payment', response: '' },
    { date: '2026-11-30', note: 'TriumphPay: debtor will pay 12/04/2026', response: 'Default | W/P 12/04/2026' },
  ];
  const raw = (payDate: string) => ({
    issues: [{ kind: 'claim', amount: null, text: 'Claim on hold', quote: 'cleared of a claim before we can release payment' }],
    payment: { info: true, payDate, quote: 'debtor will pay 12/04/2026' },
  });
  it('drops the claim when the will-pay note is newer, and says no payment info is missing', () => {
    const r = groundReading(raw('2026-12-04'), notes);
    expect(r.issues[0].date).toBe('2026-11-06');
    expect(r.payment.noteDate).toBe('2026-11-30');
    expect(evaluateInvoice(inv(67), r, TODAY).map((f) => f.kind)).not.toContain('claim');
  });
  it('keeps the claim when it was written after the will-pay note', () => {
    const later: NoteRow[] = [{ date: '2026-11-01', note: 'TriumphPay: debtor will pay 12/04/2026', response: '' }, { date: '2026-11-20', note: 'Now a claim before we can release payment was raised', response: '' }];
    const r = groundReading({ issues: [{ kind: 'claim', amount: null, text: 'x', quote: 'a claim before we can release payment' }], payment: { info: true, payDate: '2026-12-04', quote: 'debtor will pay 12/04/2026' } }, later);
    expect(evaluateInvoice(inv(67), r, TODAY).map((f) => f.kind)).toContain('claim');
  });
  it('never settles a chargeback that already happened', () => {
    const r = groundReading({ issues: [{ kind: 'chargeback', amount: null, text: 'x', quote: 'cleared of a claim before we can release payment' }], payment: { info: true, payDate: '2026-12-04', quote: 'debtor will pay 12/04/2026' } }, notes);
    expect(evaluateInvoice(inv(67), r, TODAY).map((f) => f.kind)).toContain('chargeback');
  });
});

describe('a note that is only a date', () => {
  const notes: NoteRow[] = [
    { date: '2026-11-03', note: 'we are still missing the Pratt Scale ticket for the load', response: '' },
    { date: '2026-11-23', note: '12/15/2026', response: '' },
  ];
  it('is the pay date, and settles the paperwork problem written before it', () => {
    const r = groundReading({ issues: [{ kind: 'paperwork', amount: null, text: 'Scale ticket missing', quote: 'still missing the Pratt Scale ticket' }] }, notes);
    expect(r.payment).toMatchObject({ info: true, date: '2026-12-15', noteDate: '2026-11-23' });
    expect(evaluateInvoice(inv(58), r, TODAY).map((f) => f.kind)).not.toContain('paperwork');
    expect(evaluateInvoice(inv(75), r, TODAY).map((f) => f.kind)).not.toContain('no_payment');
  });
  it('ignores notes that merely contain a date', () => {
    expect(groundReading({}, [{ date: '2026-11-03', note: 'called on 12/15/2026 and left a message', response: '' }]).payment.info).toBe(false);
  });
});

describe('a pay date with a short word', () => {
  it('reads "12/23 via TPay" as the pay date, with the year of the note', () => {
    const notes: NoteRow[] = [
      { date: '2026-11-17', note: 'called, no answer, ps requested', response: '' },
      { date: '2026-11-30', note: '12/23 via TPay', response: '' },
    ];
    const r = groundReading({}, notes);
    expect(r.payment).toMatchObject({ info: true, date: '2026-12-23', noteDate: '2026-11-30' });
  });
  it('rolls a date without a year into next year when it is long before the note', () => {
    expect(groundReading({}, [{ date: '2026-12-20', note: '1/5', response: '' }]).payment.date).toBe('2027-01-05');
  });
  it('does not take sentences that start with a date', () => {
    expect(groundReading({}, [{ date: '2026-11-30', note: '10/21 broker says invoice is a duplicate', response: '' }]).payment.info).toBe(false);
  });
});
