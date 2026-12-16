import { describe, expect, it } from 'vitest';
import { brokersOf, lettersOf, ownersOf, type Assignment } from './collections';

const b = (key: string, name: string) => ({ key, name });
const brokers = [b('ARRIVE', 'Arrive Logistics'), b('CH ROBINSON', 'C.H. Robinson'), b('COYOTE', 'Coyote'), b('10 4', '10-4 Global'), b('ZED', 'Zed')];
const person = (email: string, letters: string, added: string[] = [], removed: string[] = []): Assignment => ({ email, team: 'Team 1', letters, added, removed });

describe('collections', () => {
  it('reads letters, lists and ranges', () => {
    expect([...lettersOf('a, c-e')].join('')).toBe('ACDE');
    expect([...lettersOf('AB 0-2')].join('')).toBe('AB012');
  });
  it('gives a person their letters without the removed broker, which goes to whoever is named for it', () => {
    const people = [person('one', 'C'), person('two', 'A', ['CH ROBINSON'])];
    expect(brokersOf('one', brokers, people).map((x) => x.name)).toEqual(['Coyote']);
    expect(brokersOf('two', brokers, people).map((x) => x.name)).toEqual(['Arrive Logistics', 'C.H. Robinson']);
  });
  it('shows brokers nobody has and brokers two people have', () => {
    const owners = ownersOf(brokers, [person('one', 'C', [], ['CH ROBINSON']), person('two', 'C')]);
    expect(owners.get('COYOTE')).toEqual(['one', 'two']);
    expect(owners.get('CH ROBINSON')).toEqual(['two']);
    expect(owners.get('ZED')).toEqual([]);
  });
});
