import { describe, expect, it } from 'vitest';
import { updateKind } from '@/lib/updateCheck';

describe('updateKind', () => {
  it('does nothing on the published build', () => {
    expect(updateKind('200', { id: '200', urgentSince: 150 })).toBe('none');
  });
  it('offers an ordinary update', () => {
    expect(updateKind('200', { id: '300', urgentSince: 150 })).toBe('normal');
  });
  it('is urgent when the tab is older than the urgent mark, even after later releases', () => {
    expect(updateKind('200', { id: '300', urgentSince: 250 })).toBe('urgent');
    expect(updateKind('200', { id: '900', urgentSince: 250 })).toBe('urgent');
  });
});
