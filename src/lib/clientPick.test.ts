import { describe, expect, it } from 'vitest';
import { exactClientName, matchClientNames, uniqueClientNames } from './clientPick';

const names = ['Acme Trucking LLC', 'Blue Line Freight', 'Cedar Haulers', 'Line Haul Co'];

describe('client picker', () => {
  it('lists names that start with the text before names that contain it', () => {
    expect(matchClientNames(names, 'line')).toEqual(['Line Haul Co', 'Blue Line Freight']);
  });

  it('shows the first names for empty text and caps the list', () => {
    expect(matchClientNames(names, '', 2)).toEqual(['Acme Trucking LLC', 'Blue Line Freight']);
  });

  it('only accepts a name from the list', () => {
    expect(exactClientName(names, '  acme   trucking llc ')).toBe('Acme Trucking LLC');
    expect(exactClientName(names, 'Acme Trucking')).toBeNull();
    expect(exactClientName(names, '')).toBeNull();
  });

  it('merges lists without duplicates', () => {
    expect(uniqueClientNames(['b', 'A'], ['a ', 'C'])).toEqual(['A', 'b', 'C']);
  });
});
