import { describe, expect, it } from 'vitest';
import { findDuplicateClients } from './clientMerge';

const c = (id: number, name: string, companyId: number | null = 1) => ({ id, name, companyId, companyName: 'T' + companyId });

describe('findDuplicateClients', () => {
  it('groups names that differ only by case, punctuation or LLC/Inc', () => {
    const groups = findDuplicateClients(
      [c(1, 'STRONG PURPLE LOGISTICS INC'), c(2, 'Strong Purple Logistics'), c(3, 'Other Co')],
      (_team, name) => (name.includes('INC') ? 5 : 1)
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].members.map((m) => m.id)).toEqual([1, 2]);
  });

  it('keeps teams apart', () => {
    expect(findDuplicateClients([c(1, 'Acme LLC', 1), c(2, 'Acme', 2)], () => 0)).toEqual([]);
  });

  it('suggests the busiest member first', () => {
    const [g] = findDuplicateClients([c(1, 'Acme'), c(2, 'Acme LLC')], (_t, n) => (n === 'Acme LLC' ? 9 : 2));
    expect(g.members[0].id).toBe(2);
  });
});
