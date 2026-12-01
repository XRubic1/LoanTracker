/** The function's side of the 404 fallback, against a made-up portal. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchInvoiceFile, reachableInvoiceFiles, type PortalSession } from '../../supabase/functions/_shared/truPortal';
import { portalFileUrl } from './fileRelay';
import { MERGED_FAILED } from './portalDocuments';

const session: PortalSession = {
  base: 'https://clients.trufunding.net',
  username: 'USER',
  clientNo: 'USER',
  token: 'secret-token',
  apiKey: 'k',
};

const PDF = '%PDF-1.4\nbody\n%%EOF';

interface Setup {
  /** Names in TMP_Images that exist, as the server reads them (decoded). */
  stored: string[];
  previewId?: number;
  merged?: () => Response;
}

function portal({ stored, previewId = 55, merged = () => new Response(`${PDF}\n<html></html>`) }: Setup) {
  const asked: { url: URL; method: string; redirect?: string }[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    asked.push({ url, method: init.method ?? 'GET', redirect: init.redirect });
    if (url.pathname === '/api/invoicesdetailsImagesUrl_trufunding') {
      return Response.json(
        ['rate con.pdf', 'pod %23900.pdf'].map((name, i) => ({
          ImageKey: i + 1,
          FileName: name,
          TmpPath: `http://clients.trufunding.net/TMP_Images/${name}`,
        }))
      );
    }
    if (url.pathname === '/api/invoicesdetailsUrl_trufunding') return Response.json([{ FilePreviewId: previewId }]);
    if (url.hostname === 'reports.trufunding.net') return merged();
    const name = decodeURIComponent(url.pathname.replace('/TMP_Images/', ''));
    return new Response(init.method === 'HEAD' ? null : PDF, { status: stored.includes(name) ? 200 : 404 });
  });
  return asked;
}

afterEach(() => vi.unstubAllGlobals());

const text = (data: Uint8Array) => new TextDecoder().decode(data);

describe('reachableInvoiceFiles', () => {
  it('finds a file stored with "#" where the portal lists "%23"', async () => {
    const asked = portal({ stored: ['rate con.pdf', 'pod #900.pdf'] });
    const files = await reachableInvoiceFiles(session, 7, '100');
    expect(files.map((f) => f.url)).toEqual([
      'https://clients.trufunding.net/TMP_Images/rate%20con.pdf',
      'https://clients.trufunding.net/TMP_Images/pod%20%23900.pdf',
    ]);
    // Only the addresses were checked: nothing was downloaded.
    expect(asked.filter((a) => a.url.pathname.startsWith('/TMP_Images/')).every((a) => a.method === 'HEAD')).toBe(true);
    expect(text(await fetchInvoiceFile(files[1]))).toBe(PDF);
  });

  it('gets the merged PDF when a file is missing', async () => {
    const asked = portal({ stored: ['rate con.pdf'] });
    const files = await reachableInvoiceFiles(session, 7, '100');
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ merged: true, imageKey: -55, fileName: 'Invoice_100_portal_merged.pdf' });
    expect(files[0].url).toBe('https://reports.trufunding.net/FilePreview.aspx?file=55&user=USER&token=secret-token');
    // The relay accepts the address.
    expect(portalFileUrl(files[0].url)).toBe(files[0].url);
    expect(text(await fetchInvoiceFile(files[0]))).toBe(PDF);
    expect(asked.at(-1)?.redirect).toBe('manual');
  });

  it('says why a missing file cannot be had when the invoice has no merged PDF', async () => {
    portal({ stored: ['rate con.pdf'], previewId: 0 });
    const [kept, lost] = await reachableInvoiceFiles(session, 7, '100');
    expect(text(await fetchInvoiceFile(kept))).toBe(PDF);
    await expect(fetchInvoiceFile(lost)).rejects.toThrow('the portal has none for this invoice');
  });

  it('reports the merged PDF failing, never with the token in the message', async () => {
    const failures: [() => Response, string][] = [
      [() => new Response('no', { status: 500 }), '(500)'],
      [() => new Response(null, { status: 302, headers: { Location: 'https://example.com' } }), '(302)'],
      [() => new Response('<html><img src="images/403.jpg"></html>'), 'did not send a PDF'],
      [
        () => {
          throw new TypeError('error sending request for url (https://reports.trufunding.net/?token=secret-token)');
        },
        'could not be reached',
      ],
    ];
    for (const [merged, reason] of failures) {
      portal({ stored: [], merged });
      const [file] = await reachableInvoiceFiles(session, 7, '100');
      const error = await fetchInvoiceFile(file).then(
        () => new Error('it did not fail'),
        (e: Error) => e
      );
      expect(error.message).toContain(MERGED_FAILED);
      expect(error.message).toContain(reason);
      expect(error.message).not.toContain('secret-token');
    }
  });
});
