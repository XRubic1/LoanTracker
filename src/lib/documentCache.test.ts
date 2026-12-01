import { describe, expect, it } from 'vitest';
import { createDocumentCache, type DocumentRef, type ListedDocument } from './documentCache';

const ref: DocumentRef = { accountId: 1, invoice: { invoiceKey: 10, invoiceNo: '100' } };
const other: DocumentRef = { accountId: 1, invoice: { invoiceKey: 11, invoiceNo: '101' } };

/** A stand-in for the portal that counts what is asked of it. Each document is 10 bytes. */
function portal(initial: string[] = ['ratecon.pdf', 'pod.jpg']) {
  let docs: ListedDocument[] = initial.map((file_name, i) => ({ image_key: i + 1, file_name }));
  const calls = { list: 0, downloaded: [] as string[], fail: false };
  return {
    calls,
    set: (next: ListedDocument[]) => (docs = next),
    docs: () => docs,
    source: {
      list: async () => {
        calls.list += 1;
        return [...docs];
      },
      download: async (_ref: DocumentRef, wanted: ListedDocument[]) => {
        if (calls.fail) throw new Error('portal down');
        return wanted.map((d) => {
          calls.downloaded.push(d.file_name);
          return { fileName: d.file_name, blob: new Blob(['0123456789']) };
        });
      },
    },
  };
}

const isPdf = (d: ListedDocument) => d.file_name.endsWith('.pdf');

describe('createDocumentCache', () => {
  it('fetches the merged PDF again once the invoice documents change', async () => {
    const p = portal();
    const merged = { image_key: -5, file_name: 'merged.pdf', merged: true, version: '1' };
    p.set([merged]);
    const cache = createDocumentCache(p.source, 1000);
    await cache.get(ref);
    await cache.get(ref);
    p.set([{ ...merged, version: '1.2' }]);
    await cache.get(ref);
    expect(p.calls.downloaded).toEqual(['merged.pdf', 'merged.pdf']);
  });

  it('downloads each document once, but asks for the list every time', async () => {
    const p = portal();
    const cache = createDocumentCache(p.source, 1000);
    await cache.get(ref);
    const again = await cache.get(ref);
    expect(p.calls.downloaded).toEqual(['ratecon.pdf', 'pod.jpg']);
    expect(p.calls.list).toBe(2);
    expect(again.every((d) => d.blob)).toBe(true);
  });

  it('downloads only a document added since last time', async () => {
    const p = portal();
    const cache = createDocumentCache(p.source, 1000);
    await cache.get(ref);
    p.set([...p.docs(), { image_key: 3, file_name: 'lumper.pdf' }]);
    const files = await cache.get(ref);
    expect(p.calls.downloaded).toEqual(['ratecon.pdf', 'pod.jpg', 'lumper.pdf']);
    expect(files.map((f) => f.file_name)).toEqual(['ratecon.pdf', 'pod.jpg', 'lumper.pdf']);
  });

  it('forgets a removed document', async () => {
    const p = portal();
    const cache = createDocumentCache(p.source, 1000);
    await cache.get(ref);
    p.set([p.docs()[0]]);
    expect((await cache.get(ref)).map((f) => f.file_name)).toEqual(['ratecon.pdf']);
  });

  it('downloads only the wanted documents, then only the rest when all are needed', async () => {
    const p = portal();
    const cache = createDocumentCache(p.source, 1000);
    const first = await cache.get(ref, { want: isPdf });
    expect(p.calls.downloaded).toEqual(['ratecon.pdf']);
    expect(first.map((f) => Boolean(f.blob))).toEqual([true, false]);
    await cache.get(ref);
    expect(p.calls.downloaded).toEqual(['ratecon.pdf', 'pod.jpg']);
  });

  it('shares one download between requests made together', async () => {
    const p = portal();
    const cache = createDocumentCache(p.source, 1000);
    await Promise.all([cache.get(ref), cache.get(ref), cache.get(ref, { want: isPdf })]);
    expect(p.calls.downloaded).toEqual(['ratecon.pdf', 'pod.jpg']);
  });

  it('makes no request at all when reusing what was just read', async () => {
    const p = portal();
    const cache = createDocumentCache(p.source, 1000);
    await cache.get(ref, { want: isPdf });
    const files = await cache.get(ref, { want: isPdf, reuse: true });
    expect(p.calls.list).toBe(1);
    expect(files[0].blob).not.toBeNull();
  });

  it('tries again after a failed download', async () => {
    const p = portal();
    const cache = createDocumentCache(p.source, 1000);
    p.calls.fail = true;
    await expect(cache.get(ref)).rejects.toThrow('portal down');
    p.calls.fail = false;
    expect((await cache.get(ref)).every((d) => d.blob)).toBe(true);
  });

  it('refuses files that do not match what was asked for', async () => {
    const p = portal();
    const cache = createDocumentCache({ list: p.source.list, download: async () => [] }, 1000);
    await expect(cache.get(ref)).rejects.toThrow('changed while downloading');
  });

  it('drops the oldest invoice when full, never the one being used', async () => {
    const p = portal();
    // Room for one invoice of 20 bytes.
    const cache = createDocumentCache(p.source, 25);
    await cache.get(ref);
    expect((await cache.get(other)).every((d) => d.blob)).toBe(true);
    await cache.get(other);
    expect(p.calls.downloaded).toHaveLength(4);
    await cache.get(ref);
    expect(p.calls.downloaded).toHaveLength(6);
  });
});
