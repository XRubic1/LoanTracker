import { describe, expect, it } from 'vitest';
import { inScope, otherTeams } from '@/lib/reviewScope';

const mine = new Set([1]);
const login = (client_id: number | null, team_id?: string, team?: string) => ({ client_id, can_edit: false, team_id, team });

describe('review scope', () => {
  it('keeps your own clients by default, with or without team names from the server', () => {
    expect(inScope(login(1), 'mine', 'me', mine)).toBe(true);
    expect(inScope(login(2), 'mine', 'me', mine)).toBe(false);
    expect(inScope(login(2, 'me'), 'mine', 'me', mine)).toBe(true);
    expect(inScope(login(1, 'b'), 'mine', 'me', mine)).toBe(false);
  });
  it('picks one other team, or everyone', () => {
    expect(inScope(login(2, 'b'), 'b', 'me', mine)).toBe(true);
    expect(inScope(login(2, 'c'), 'b', 'me', mine)).toBe(false);
    expect(inScope(login(2), 'all', 'me', mine)).toBe(true);
  });
  it('lists the other teams once each, by name', () => {
    expect(otherTeams([login(1, 'me', 'Mine'), login(2, 'z', 'Zed'), login(3, 'a', 'Abe'), login(4, 'z', 'Zed')], 'me')).toEqual([['a', 'Abe'], ['z', 'Zed']]);
  });
});
