import { describe, expect, it } from 'vitest';
import { batchChange, buildWatchList, nameKey, owedByClient } from './watchList';
import type { BatchRow } from './batchPattern';

const TODAY = '2026-12-04';
const b = (account_id: number, post_date: string): BatchRow => ({ account_id, post_date, amount: 1, invoice_count: 1 });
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
    batches: [],
    owed,
    insurance: new Map([[nameKey('Gamma'), { note: 'Insurance cancels in 5 days' }]]),
    accidents: new Map([[nameKey('Beta'), { note: '1 fatal accident (new)', urgent: true, weight: 100 }]]),
    today: TODAY,
  });

  it('lists clients with a problem and leaves the healthy ones out', () => {
    expect(list.map((r) => r.label)).toEqual(['Beta', 'Alpha LLC', 'Gamma Inc']);
  });
  it('sorts by how serious it is and labels the level', () => {
    expect(list.map((r) => r.level)).toEqual(['urgent', 'watch', 'watch']);
    expect(list[0].score).toBeGreaterThan(list[1].score);
  });
  it('puts urgent ones first and adds short notes and what is owed', () => {
    expect(list[0].notes).toEqual(['1 fatal accident (new)']);
    const alpha = list.find((r) => r.label === 'Alpha LLC');
    expect(alpha?.notes[0]).toContain('A/R down 25% in 30 days');
    expect(alpha?.owes).toEqual({ loan: 1200, fuel: 0 });
    expect(list.find((r) => r.label === 'Gamma Inc')?.notes).toEqual(['Insurance cancels in 5 days']);
  });
});
