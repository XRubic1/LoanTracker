/** The app's side of the 404 fallback: what the screens get from `fetchInvoicePackage`. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ListedDocument } from './documentCache';
import { MERGED_FAILED, MERGED_NOTE } from './portalDocuments';
import { fetchInvoicePackage } from './portalUpload';
import { readPortalInvoice } from './readInvoiceDocs';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase', () => ({ getSupabase: () => ({ functions: { invoke } }) }));
vi.mock('@/lib/pdfText', () => ({ pdfPageText: async () => [{ lines: ['rate confirmation'] }] }));

const merged: ListedDocument = {
  image_key: -55,
  file_name: 'Invoice_100_portal_merged.pdf',
  merged: true,
  version: '1.2',
};
const PDF = '%PDF-1.4\nbody\n%%EOF';

/** The function: answers the document list, a single download and the history entry. */
function serve(files: ListedDocument[], download: () => Blob = () => new Blob([PDF])) {
  const calls: Record<string, unknown>[] = [];
  invoke.mockImplementation(async (_name: string, { body }: { body: Record<string, unknown> }) => {
    calls.push(body);
    if (body.action === 'invoice_files') return { data: { files }, error: null };
    if (body.action === 'invoice_download') return { data: download(), error: null };
    return { data: { ok: true }, error: null };
  });
  return calls;
}

/** Each test uses its own invoice, so nothing is answered from an earlier one's kept copy. */
let key = 0;
const ask = (extra: { imageKeys?: number[]; log?: boolean } = {}) =>
  fetchInvoicePackage({ accountId: 1, invoice: { invoiceKey: (key += 1), invoiceNo: '100' }, ...extra });

afterEach(() => {
  invoke.mockReset();
  vi.unstubAllGlobals();
});

describe('fetchInvoicePackage with the merged PDF', () => {
  it('marks it, whichever file was asked for, and writes that into the history', async () => {
    const calls = serve([merged], () => new Blob([`${PDF}<html></html>`]));
    const [file] = await ask({ imageKeys: [2], log: true });
    expect(file).toMatchObject({ fileName: merged.file_name, merged: true });
    expect(await file.blob.text()).toBe(PDF);
    expect(calls.at(-1)).toMatchObject({ action: 'invoice_download_log', message: MERGED_NOTE });
  });

  it('fetches it through the file relay when there is a link', async () => {
    const calls = serve([{ ...merged, url: 'https://relay.example.workers.dev/?t=x' }]);
    vi.stubGlobal('fetch', async () => new Response(`${PDF}\r\n<html></html>`));
    const [file] = await ask();
    expect(await file.blob.text()).toBe(PDF);
    expect(calls.map((c) => c.action)).toEqual(['invoice_files']);
  });

  it('fails when the relay cannot send it either', async () => {
    serve([{ ...merged, url: 'https://relay.example.workers.dev/?t=x' }]);
    vi.stubGlobal('fetch', async () => new Response('no', { status: 502 }));
    await expect(ask()).rejects.toThrow(`${MERGED_FAILED}. The file relay could not send`);
  });

  it('fails when the portal answers with a web page', async () => {
    serve([merged], () => new Blob(['<html></html>']));
    await expect(ask()).rejects.toThrow('did not send a PDF');
  });

  it('fails with the reason for a file that is missing and has no merged PDF', async () => {
    const calls = serve([{ image_key: 1, file_name: 'pod.pdf', problem: `${MERGED_FAILED} for pod.pdf.` }]);
    await expect(ask()).rejects.toThrow('for pod.pdf');
    expect(calls.map((c) => c.action)).toEqual(['invoice_files']);
  });
});

describe('readPortalInvoice, as Batches reads an invoice', () => {
  const row = (invoiceKey: number) => ({ invoice_key: invoiceKey, invoice_no: '100', customer: 'Broker', amount: 1 });

  it('says when it read the merged PDF', async () => {
    serve([merged]);
    const { result } = await readPortalInvoice(1, row(901));
    expect(result).toMatchObject({ kind: 'doc', portalMerged: true });
  });

  it('fails with the reason when the merged PDF cannot be had', async () => {
    serve([merged], () => new Blob(['<html></html>']));
    const { result } = await readPortalInvoice(1, row(902));
    expect(result).toMatchObject({ kind: 'failed', reason: expect.stringContaining(MERGED_FAILED) });
  });
});
