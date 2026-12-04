import { describe, expect, it } from 'vitest';
import { batchChange, buildWatchList, nameKey, owedByClient, salesChange } from './watchList';
import type { BatchRow } from './batchPattern';

const TODAY = '2026-12-04';
const b = (account_id: number, post_date: string, amount = 1): BatchRow => ({ account_id, post_date, amount, invoice_count: 1 });
const days = (n: number) => new Date(Date.parse(TODAY + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);

describe('batch change', () => {
  const usual = [20, 22, 25, 27, 30, 32, 35, 37, 40, 42, 45, 47, 50, 52, 55, 57].map((n) => b(1, days(n))); // 4 per 14 days
  it('is quiet when nothing came in for a week', () => {
    const c = batchChange(usual, TODAY);
    expect(c.kind).toBe('quiet');
    expect(c.note).toContain('No batch for 20 days');
  });
  it('is slowed when the last two weeks are far under the usual pace', () => {
    const c = batchChange([...usual, b(1, days(2))], TODAY);
    expect(c.kind).toBe('slowed');
    expect(c.note).toContain('1 in 2 weeks (usually 4)');
  });
  it('is fine at the usual pace', () => {
    const rows = [...usual, b(1, days(1)), b(1, days(4)), b(1, days(8)), b(1, days(11))];
    expect(batchChange(rows, TODAY).kind).toBeNull();
  });
  it('does not judge a client with few batches', () => {
    expect(batchChange([b(1, days(30))], TODAY).kind).toBeNull();
  });
});

describe('sales change', () => {
  const history = [b(1, days(100), 5000), b(1, days(80), 20000), b(1, days(50), 20000)]; // usual: 20,000 per 30 days
  it('flags sales that fell a lot against the usual 30 days', () => {
    const c = salesChange([...history, b(1, days(5), 6000)], TODAY);
    expect(c.falling).toBe(true);
    expect(Math.round(c.percent ?? 0)).toBe(-70);
    expect(c.amount).toBe(-14000);
  });
  it('does not flag steady or growing sales', () => {
    expect(salesChange([...history, b(1, days(5), 19000)], TODAY).falling).toBe(false);
    expect(salesChange([...history, b(1, days(5), 40000)], TODAY).falling).toBe(false);
  });
  it('does not judge a new client or a tiny one', () => {
    expect(salesChange([b(1, days(40), 20000), b(1, days(5), 100)], TODAY).falling).toBe(false);
    expect(salesChange([b(1, days(100), 500), b(1, days(50), 500), b(1, days(5), 1)], TODAY).falling).toBe(false);
  });
});

describe('names and what is owed', () => {
  it('matches names ignoring LLC, INC and punctuation', () => {
    expect(nameKey('Pure Logistics LLC')).toBe(nameKey('PURE LOGISTICS, llc'));
    expect(nameKey('S & S Logistics Inc')).toBe(nameKey('S and S Logistics'));
  });
  it('adds up active loans and open fuel', () => {
    const owed = owedByClient(
      [
        { client: 'Pure Logistics', hidden: false, paidCount: 1, totalInstallments: 4, remaining: 3000 },
        { client: 'Pure Logistics LLC', hidden: false, paidCount: 4, totalInstallments: 4, remaining: 0 },
        { client: 'Pure Logistics', hidden: true, paidCount: 0, totalInstallments: 4, remaining: 999 },
      ],
      [{ client: 'pure logistics', remaining: 500 }]
    );
    expect(owed.get(nameKey('Pure Logistics'))).toEqual({ loan: 3000, fuel: 500 });
  });
});

describe('watch list', () => {
  const day = (account_id: number, d: string, ar_balance: number) => ({ account_id, day: d, ar_balance, total_loan: 0, credit_limit: 0 });
  // Alpha's A/R fell, but its sales did not: A/R is not a reason. Alpha's sales fell, in the batches below.
  const daily = [
    day(1, '2026-11-04', 400000),
    day(1, '2026-12-04', 300000),
    day(2, '2026-11-04', 400000),
    day(2, '2026-12-04', 410000),
    day(3, '2026-11-04', 100000),
    day(3, '2026-12-04', 100000),
  ];
  const owed = owedByClient([{ client: 'Alpha', hidden: false, paidCount: 0, totalInstallments: 2, remaining: 1200 }], []);
  const list = buildWatchList({
    accounts: [
      { id: 1, label: 'Alpha LLC' },
      { id: 2, label: 'Beta' },
      { id: 3, label: 'Gamma Inc' },
    ],
    daily,
    months: [],
    batches: [b(1, days(100), 5000), b(1, days(80), 60000), b(1, days(50), 60000), b(1, days(5), 20000)],
    owed,
    insurance: new Map([[nameKey('Gamma'), { note: 'Insurance cancels in 5 days' }]]),
    accidents: new Map([[nameKey('Beta'), { note: '1 fatal accident (new)', urgent: true, weight: 100 }]]),
    today: TODAY,
  });

  it('lists clients with a problem and leaves the healthy ones out', () => {
    expect(list.map((r) => r.label)).toEqual(['Beta', 'Alpha LLC', 'Gamma Inc']);
  });
  it('sorts by how serious it is and labels the level', () => {
    expect(list.map((r) => r.level)).toEqual(['urgent', 'high', 'watch']);
    expect(list[0].score).toBeGreaterThan(list[1].score);
  });
  it('puts urgent ones first and adds short notes and what is owed', () => {
    expect(list[0].notes).toEqual(['1 fatal accident (new)']);
    const alpha = list.find((r) => r.label === 'Alpha LLC');
    expect(alpha?.notes[0]).toContain('Sales down 67%');
    expect(alpha?.salesShort).toBe('Sales −67%');
    expect(alpha?.owes).toEqual({ loan: 1200, fuel: 0 });
    expect(list.find((r) => r.label === 'Gamma Inc')?.notes).toEqual(['Insurance cancels in 5 days']);
  });
});
