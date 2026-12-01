import { describe, expect, it } from 'vitest';
import {
  fetchMergedPdf,
  fileAddresses,
  MERGED_FAILED,
  pdfOnly,
  reachableDocuments,
  type PortalDocument,
  type PortalDocumentSource,
} from './portalDocuments';

const folder = 'https://clients.trufunding.net/TMP_Images/';
const preview = { id: 900, url: 'https://reports.trufunding.net/FilePreview.aspx?file=900&user=u&token=t' };

const file = (imageKey: number, tmpName: string): PortalDocument => ({
  imageKey,
  fileName: tmpName,
  ...fileAddresses(`${folder}${tmpName}`),
});

/** A portal where the listed addresses exist and every other one answers 404. */
function portal(existing: string[], offer: PortalDocumentSource['preview'] = async () => preview) {
  const calls = { checked: [] as string[], previews: 0 };
  return {
    calls,
    source: {
      status: async (url: string) => {
        calls.checked.push(url);
        return existing.includes(url) ? 200 : 404;
      },
      preview: async () => {
        calls.previews += 1;
        return offer();
      },
    } satisfies PortalDocumentSource,
  };
}

describe('fileAddresses', () => {
  it('keeps the raw spelling first, and offers the decoded one for a name with escapes', () => {
    expect(fileAddresses('http://clients.trufunding.net/TMP_Images/Scan %23900_1.pdf')).toEqual({
      url: `${folder}Scan%20%2523900_1.pdf`,
      altUrl: `${folder}Scan%20%23900_1.pdf`,
    });
    expect(fileAddresses(`${folder}con%3A1.pdf`).url).toBe(`${folder}con%253A1.pdf`);
  });

  it('has no second spelling for an ordinary name, a lone percent sign, or a name that would become a path', () => {
    expect(fileAddresses(`${folder}rate con.pdf`)).toEqual({ url: `${folder}rate%20con.pdf` });
    expect(fileAddresses(`${folder}100% done.pdf`).altUrl).toBeUndefined();
    expect(fileAddresses(`${folder}..%2Fweb.config`).altUrl).toBeUndefined();
    expect(fileAddresses(`${folder}%2E%2E`).altUrl).toBeUndefined();
    // An escape that is not text is left as it is.
    expect(fileAddresses(`${folder}a%FF.pdf`).altUrl).toBeUndefined();
  });
});

describe('reachableDocuments', () => {
  const plain = file(1, 'ratecon.pdf');
  const hashed = file(2, 'pod %23900.pdf');

  it('leaves files that answer as they are, without asking for the merged PDF', async () => {
    const p = portal([plain.url, hashed.url]);
    const found = await reachableDocuments([plain, hashed], '100', p.source);
    expect(found.map((f) => f.url)).toEqual([plain.url, hashed.url]);
    expect(found.every((f) => !f.merged && !f.problem && !('altUrl' in f))).toBe(true);
    expect(p.calls.previews).toBe(0);
  });

  it('uses the second spelling when the first answers 404', async () => {
    const p = portal([plain.url, hashed.altUrl!]);
    const found = await reachableDocuments([plain, hashed], '100', p.source);
    expect(found.map((f) => f.url)).toEqual([plain.url, hashed.altUrl]);
    expect(p.calls.previews).toBe(0);
  });

  it('gives the merged PDF alone when even one file is missing', async () => {
    const p = portal([plain.url]);
    expect(await reachableDocuments([plain, hashed], '100/R', p.source)).toEqual([
      {
        imageKey: -900,
        fileName: 'Invoice_100_R_portal_merged.pdf',
        url: preview.url,
        merged: true,
        version: '1.2',
      },
    ]);
  });

  it('does not fall back for any answer other than 404', async () => {
    for (const status of [async () => 500, async () => 403, async () => Promise.reject(new Error('timed out'))]) {
      const p = portal([]);
      const found = await reachableDocuments([plain], '100', { ...p.source, status });
      expect(found.map((f) => f.url)).toEqual([plain.url]);
      expect(p.calls.previews).toBe(0);
    }
  });

  it('keeps the files that exist and says why the others fail when there is no merged PDF', async () => {
    const none = portal([plain.url], async () => null);
    const [kept, lost] = await reachableDocuments([plain, hashed], '100', none.source);
    expect(kept.problem).toBeUndefined();
    expect(lost.problem).toBe(`${MERGED_FAILED} for pod %23900.pdf: the portal has none for this invoice.`);

    const broken = portal([], async () => {
      throw new Error('the portal did not answer when asked for it');
    });
    const [only] = await reachableDocuments([plain], '100', broken.source);
    expect(only.problem).toContain('did not answer when asked for it');
  });

  it('answers an invoice with no documents with none', async () => {
    const p = portal([]);
    expect(await reachableDocuments([], '100', p.source)).toEqual([]);
    expect(p.calls.previews).toBe(0);
  });
});

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array | null) => (data ? new TextDecoder().decode(data) : null);

describe('the merged PDF', () => {
  const whole = '%PDF-1.4\npages\n%%EOF';

  it('is cut off after the last end mark, dropping the web page the portal adds', () => {
    expect(text(pdfOnly(bytes(`${whole}\n\n<!DOCTYPE html><html></html>\r\n`)))).toBe(whole);
    expect(text(pdfOnly(bytes('%PDF-1.4\nfirst\n%%EOF\nsecond\n%%EOF')))).toBe('%PDF-1.4\nfirst\n%%EOF\nsecond\n%%EOF');
  });

  it('is refused when it is a web page or cut short', () => {
    expect(pdfOnly(bytes('<!DOCTYPE html><img src="images/403.jpg">'))).toBeNull();
    expect(pdfOnly(bytes('%PDF-1.4\nhalf a file'))).toBeNull();
    expect(pdfOnly(new Uint8Array())).toBeNull();
  });

  it('reaches the app trimmed', async () => {
    const blob = await fetchMergedPdf(async () => new Blob([`${whole}<html></html>`]));
    expect(await blob.text()).toBe(whole);
    expect(blob.type).toBe('application/pdf');
  });

  it('reports a real failure when it cannot be had either', async () => {
    await expect(
      fetchMergedPdf(async () => {
        throw new Error('The file relay could not send it (502).');
      })
    ).rejects.toThrow(`${MERGED_FAILED}. The file relay could not send it (502).`);
    await expect(fetchMergedPdf(async () => new Blob(['<html></html>']))).rejects.toThrow('did not send a PDF');
    // The function's own message is not repeated.
    await expect(
      fetchMergedPdf(async () => {
        throw new Error(`${MERGED_FAILED} (500).`);
      })
    ).rejects.toThrow(new Error(`${MERGED_FAILED} (500).`));
  });
});
