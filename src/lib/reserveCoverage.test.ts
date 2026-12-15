import { describe, expect, it } from 'vitest';
import type { Reserve } from '@/types';
import { accountedFor, coverage, splitNegative, type CoverageLine, type ReserveLedger } from '@/lib/reserveCoverage';

let key = 100;
const line = (date: string, amount: number, extra: Partial<CoverageLine> = {}): CoverageLine => ({
  date,
  amount,
  invNo: String((key += 1)),
  invoiceKey: key,
  broker: 'Broker',
  activity: amount > 0 ? 'Pmt' : 'C/B',
  description: '',
  ...extra,
});

const reserve = (extra: Partial<Reserve>): Reserve => ({
  id: 1,
  client: 'Sapa',
  amount: 2898.32,
  installments: 4,
  date: '2026-12-01',
  freqDays: 7,
  note: '',
  paidCount: 0,
  deductionDates: [],
  deductionNotes: [],
  ...extra,
});

const ledger = (start: number, lines: CoverageLine[], portalReserve?: number): ReserveLedger => {
  const closing = Math.round((start + lines.reduce((s, l) => s + l.amount, 0)) * 100) / 100;
  return { start, lines, closing, portalReserve: portalReserve ?? closing };
};

describe('splitNegative', () => {
  it('calls what is left of the old negative old', () => {
    const split = splitNegative(-2898.32, [line('2026-12-05', 2298.32)]);
    expect(split).toMatchObject({ startNegative: 2898.32, old: 600, added: 0, pieces: [] });
  });

  it('separates a charge back that came after payments', () => {
    const split = splitNegative(-2898.32, [line('2026-12-05', 2500), line('2026-12-10', -201.68, { invNo: '77' })]);
    expect(split.old).toBe(398.32);
    expect(split.added).toBe(201.68);
    expect(split.pieces).toMatchObject([{ date: '2026-12-10', invNo: '77', broker: 'Broker', activity: 'C/B', amount: 201.68 }]);
  });

  it('calls it all new when the old negative was cleared first', () => {
    const split = splitNegative(-2898.32, [line('2026-12-05', 3000), line('2026-12-09', -701.68)]);
    expect(split.old).toBe(0);
    expect(split.added).toBe(600);
  });

  it('pays the old negative before the new one, then the oldest new one', () => {
    const split = splitNegative(-100, [line('2026-12-02', -50), line('2026-12-03', -70), line('2026-12-04', 180)]);
    expect(split.old).toBe(0);
    expect(split.pieces.map((p) => [p.date, p.amount])).toEqual([['2026-12-03', 40]]);
  });

  it('takes back what an invoice added when that invoice is paid later', () => {
    const charge = line('2026-12-02', -500);
    const split = splitNegative(-1000, [charge, { ...charge, date: '2026-12-06', amount: 500 }]);
    expect(split).toMatchObject({ old: 1000, added: 0, pieces: [] });
  });

  it('counts only the part below zero', () => {
    const split = splitNegative(250, [line('2026-12-02', -600)]);
    expect(split).toMatchObject({ startNegative: 0, old: 0, added: 350 });
  });

  it('nets funding-day lines and a charge with its reversal', () => {
    const batch = { invNo: '0', invoiceKey: 0 };
    const charge = line('2026-12-03', -900);
    const split = splitNegative(-100, [
      line('2026-12-02', -500, { ...batch, activity: 'Pmt' }),
      line('2026-12-02', 520, { ...batch, activity: 'Held' }),
      charge,
      { ...charge, amount: 900 },
    ]);
    expect(split).toMatchObject({ old: 80, added: 0 });
  });
});

describe('accountedFor', () => {
  it('adds up the running entries and takes the newest set-up day', () => {
    const acc = accountedFor([
      reserve({ paidCount: 1, createdAt: '2026-12-01T15:00:00Z' }),
      reserve({ id: 2, amount: 500, installments: 1, createdAt: '2026-12-09T02:00:00Z' }),
      reserve({ id: 3, amount: 999, installments: 1, paidCount: 1 }),
    ]);
    expect(acc).toEqual({ amount: 3398.32, deducted: 724.58, entries: 2, since: '2026-12-08' });
  });

  it('is null with nothing running', () => {
    expect(accountedFor([reserve({ paidCount: 4 })])).toBeNull();
  });
});

describe('coverage', () => {
  it('shows what of 3,500 is not accounted for', () => {
    const c = coverage(2000, -3500, ledger(-2000, [line('2026-12-10', -1500)]));
    expect(c).toMatchObject({ negative: 3500, covered: 2000, uncovered: 1500, difference: 1500 });
  });

  it('counts an older negative above the accounted amount as not accounted for', () => {
    const c = coverage(1000, -1800, ledger(-1500, [line('2026-12-10', -300)]));
    expect(c).toMatchObject({ covered: 1000, uncovered: 800 });
  });

  it('gives only the difference without history', () => {
    const c = coverage(2898.32, -600, null);
    expect(c).toMatchObject({ negative: 600, split: null, covered: null, uncovered: null, difference: -2298.32, mismatch: false });
  });

  it('does not split when the history disagrees with the portal', () => {
    const c = coverage(1000, -900, ledger(-1000, [], -750));
    expect(c).toMatchObject({ negative: 750, split: null, mismatch: true });
  });

  it('is not negative when the reserve is positive', () => {
    expect(coverage(1000, 45, null).negative).toBe(0);
  });
});
