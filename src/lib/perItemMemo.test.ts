import { describe, expect, it, vi } from 'vitest';
import { memoFor, type ItemMemo } from '@/lib/perItemMemo';

describe('memoFor', () => {
  it('works an item out once while its inputs stay the same', () => {
    const store: ItemMemo<number> = new Map();
    const make = vi.fn(() => 7);
    const a = {};
    expect(memoFor(store, 1, [a, 'x'], make)).toBe(7);
    expect(memoFor(store, 1, [a, 'x'], make)).toBe(7);
    expect(make).toHaveBeenCalledTimes(1);
  });

  it('works it out again when an input changes, and keeps null answers', () => {
    const store: ItemMemo<number | null> = new Map();
    const make = vi.fn(() => null);
    memoFor(store, 1, [{}], make);
    memoFor(store, 1, [{}], make);
    expect(make).toHaveBeenCalledTimes(2);
    const same = {};
    memoFor(store, 2, [same], make);
    memoFor(store, 2, [same], make);
    expect(make).toHaveBeenCalledTimes(3);
  });
});
