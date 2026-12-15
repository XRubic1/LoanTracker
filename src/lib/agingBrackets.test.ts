import { describe, expect, it } from 'vitest';
import { agingByClient, bracketIndex } from './agingBrackets';

describe('aging brackets', () => {
  it('puts the edges in the right bracket', () => {
    expect([0, 30, 31, 45, 46, 60, 61, 90, 91, 120, 121, 400].map(bracketIndex)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 4]);
  });

  it('groups open invoices by client, skips paid ones, and totals each bracket', () => {
    const r = agingByClient(
      [
        { client: 'A', balance: 100, purchaseDate: '2026-12-10' },
        { client: 'A', balance: 50, purchaseDate: '2026-10-01' },
        { client: 'B', balance: 300, purchaseDate: '2026-11-01' },
        { client: 'B', balance: 0, purchaseDate: '2026-11-01' },
      ],
      '2026-12-15'
    );
    expect(r.clients.map((c) => c.client)).toEqual(['B', 'A']);
    expect(r.clients[1].brackets).toEqual([100, 0, 0, 50, 0]);
    expect(r.totals).toEqual([100, 300, 0, 50, 0]);
    expect(r.total).toBe(450);
    expect(r.invoices).toBe(3);
  });
});
