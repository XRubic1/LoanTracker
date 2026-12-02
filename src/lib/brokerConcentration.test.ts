import { describe, expect, it } from 'vitest';
import { concentrationRow, sortConcentration, type ConcentrationClient } from './brokerConcentration';

const debtors = [
  { name: 'AXLE LOGISTICS, LLC', balance: 14075 },
  { name: 'LANDSTAR RANGER', balance: 22600 },
  { name: 'TRAFFIX', balance: 15000 },
  { name: 'ECHO GLOBAL LOGISTICS INC', balance: 14150 },
  { name: 'PRIORITY 1 INC', balance: 14567.5 },
  { name: 'SMALL BROKER', balance: 100 },
];

const client = (id: number, label: string, ar: number, list = debtors): ConcentrationClient => ({
  id,
  label,
  snapshot: { day: '2026-12-02', ar_balance: ar, top_debtors: list },
});

describe('broker concentration', () => {
  it('lists the five biggest brokers, largest first, with their share of A/R', () => {
    const row = concentrationRow(client(1, 'PSFR', 449708.84));
    expect(row.brokers.map((b) => b.name)).toEqual([
      'LANDSTAR RANGER',
      'TRAFFIX',
      'PRIORITY 1 INC',
      'ECHO GLOBAL LOGISTICS INC',
      'AXLE LOGISTICS, LLC',
    ]);
    expect(row.brokers.map((b) => b.percent.toFixed(2))).toEqual(['5.03', '3.34', '3.24', '3.15', '3.13']);
    expect(row.warnings).toEqual([]);
    expect(row.largest).toBeCloseTo(5.03, 2);
    expect(row.asOf).toBe('2026-12-02');
  });

  it('warns for a broker over 20% of A/R, and only for that one', () => {
    const row = concentrationRow(client(2, 'Concentrated', 100000));
    expect(row.brokers[0]).toMatchObject({ name: 'LANDSTAR RANGER', over: true });
    expect(row.brokers[1].over).toBe(false);
    expect(row.warnings).toEqual(['LANDSTAR RANGER is 22.6% of A/R (limit 20%).']);
  });

  it('exactly 20% is not over the limit', () => {
    const row = concentrationRow(client(3, 'Edge', 100000, [{ name: 'A', balance: 20000 }]));
    expect(row.brokers[0].over).toBe(false);
    expect(row.warnings).toEqual([]);
  });

  it('a client with no snapshot yet has no brokers and no warning', () => {
    const row = concentrationRow({ id: 4, label: 'New', snapshot: null });
    expect(row).toMatchObject({ brokers: [], warnings: [], arBalance: null, largest: null });
  });

  it('puts warnings first, then the biggest share, then clients with no data', () => {
    const sorted = sortConcentration([
      concentrationRow({ id: 4, label: 'No data', snapshot: null }),
      concentrationRow(client(1, 'Calm', 449708.84)),
      concentrationRow(client(2, 'Concentrated', 100000)),
      concentrationRow(client(5, 'Medium', 200000)),
    ]);
    expect(sorted.map((r) => r.label)).toEqual(['Concentrated', 'Medium', 'Calm', 'No data']);
  });
});
