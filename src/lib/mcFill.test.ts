import { describe, expect, it } from 'vitest';
import { FILL_CHUNK, fillChunks } from '@/lib/mcLookupApi';

describe('fillChunks', () => {
  it('cuts the names into requests of at most the size the function reads', () => {
    const names = Array.from({ length: FILL_CHUNK * 2 + 3 }, (_, i) => `Broker ${i}`);
    const chunks = fillChunks(names);
    expect(chunks.map((c) => c.length)).toEqual([FILL_CHUNK, FILL_CHUNK, 3]);
    expect(chunks.flat()).toEqual(names);
  });

  it('sends nothing for no names', () => {
    expect(fillChunks([])).toEqual([]);
  });
});
