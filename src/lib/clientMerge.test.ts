import { describe, expect, it } from 'vitest';
import { findDuplicateClients, looksLikeSameClient } from './clientMerge';

const c = (name: string, companyId: number | null = 1, id: number | null = null) => ({ id, name, companyId, companyName: 'T' + companyId });

describe('looksLikeSameClient', () => {
  it('ignores case, punctuation and LLC/Inc', () => {
    expect(looksLikeSameClient('STRONG PURPLE LOGISTICS INC', 'Strong Purple Logistics')).toBe(true);
    expect(looksLikeSameClient('S & S Logistics', 's and s logistics llc')).toBe(true);
  });

  it('accepts a name that is the start of another', () => {
    expect(looksLikeSameClient('Adams', 'Adams Express LLC')).toBe(true);
    expect(looksLikeSameClient('LUNA', 'Luna Cargo')).toBe(true);
  });

  it('does not join names that merely share a later word', () => {
    expect(looksLikeSameClient('Acme Express', 'Adams Express')).toBe(false);
    expect(looksLikeSameClient('Star BG', 'BG Star')).toBe(false);
  });
});

describe('findDuplicateClients', () => {
  it('groups look-alike names and suggests the busiest to keep', () => {
    const groups = findDuplicateClients([c('Adams'), c('Adams Express LLC'), c('Other Co')], (_t, n) => (n === 'Adams' ? 2 : 1));
    expect(groups).toHaveLength(1);
    expect(groups[0].members.map((m) => m.name)).toEqual(['Adams', 'Adams Express LLC']);
  });

  it('keeps teams apart and counts a name once', () => {
    expect(findDuplicateClients([c('Acme LLC', 1), c('Acme', 2)], () => 0)).toEqual([]);
    expect(findDuplicateClients([c('Acme', 1), c('acme', 1)], () => 0)).toEqual([]);
  });

  it('chains three spellings into one group', () => {
    const [g] = findDuplicateClients([c('Luna'), c('Luna Cargo'), c('Luna Cargo Inc')], () => 0);
    expect(g.members).toHaveLength(3);
  });
});
