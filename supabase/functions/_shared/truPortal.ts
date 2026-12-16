/** TruFunding ClientWeb portal: login, batches, file upload, process. Same calls the portal's own page makes. */
import { atMost } from '../../../src/lib/inBatches.ts';
import {
  INVOICE_IMAGE_PATH,
  INVOICE_INPUT_PATH,
  invoiceImageBody,
  invoiceInputBody,
  PORTAL_JSON_HEADERS,
  portalJson,
} from './portalPayload.ts';
import { isRecordFresh, readDebtorRecord, storedFrom, withStored, type DebtorRecord, type StoredBroker } from './debtorRecord.ts';
import { REPORT_FILE_URL } from '../../../src/lib/fileRelay.ts';
import {
  fileAddresses,
  MERGED_FAILED,
  pdfOnly,
  reachableDocuments,
  type PortalDocument,
} from '../../../src/lib/portalDocuments.ts';

/** Constant the portal's own web app sends with every call. */
const PORTAL_CODE = 'dnCFStezzga';
const FETCH_TIMEOUT_MS = 60_000;

export interface PortalSession {
  base: string;
  username: string;
  clientNo: string;
  token: string;
  /** Key the portal's own pages send when saving images to an invoice. */
  apiKey: string;
}

export interface PortalInvoice {
  invoiceKey: number;
  invoiceNo: string;
  debtorName: string;
  poId: string;
  debtorKey: number;
  amount: number;
  balance: number;
  invoiceDate: string | null;
  batchNo: string;
}

export interface PortalBatch {
  BatchUploadId: number;
  BatchNo: string;
  ClientKey?: string | number | null;
  Note?: string | null;
  StatusBatch?: string | null;
}

/** Only the portal's own host may receive saved credentials. */
export function normalizePortalUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:') return null;
    if (!(url.hostname === 'trufunding.net' || url.hostname.endsWith('.trufunding.net'))) return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function request(url: string, init: RequestInit): Promise<Response> {
  return await fetch(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
}

async function postJson(base: string, path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await request(`${base}${path}`, {
    method: 'POST',
    headers: PORTAL_JSON_HEADERS,
    body: portalJson(body),
  });
  const text = await response.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`Portal returned an unexpected response (${response.status}).`);
  }
  if (!response.ok) throw new Error(`Portal error ${response.status}.`);
  return data;
}

export async function portalLogin(base: string, username: string, password: string): Promise<PortalSession> {
  const data = await postJson(base, '/api/UserLogin', {
    username,
    password,
    ModuleName: 'FACTORSOFTLOGISTIC',
    CallerId: 'FactorSoftClientWeb',
    code_in: PORTAL_CODE,
  });
  if (String(data.StatusResponse) !== '1') {
    throw new Error(String(data.InfoResponse || 'Portal login failed. Check the username and password.'));
  }
  return { base, username, clientNo: String(data.ClientNo ?? ''),
    token: String(data.Token ?? ''),
    apiKey: String(data.ApiKey ?? ''),
  };
}

export async function listBatches(session: PortalSession, processed = false): Promise<PortalBatch[]> {
  const query = JSON.stringify({
    username: session.username,
    token: session.token,
    ClientNo: session.clientNo,
    CallMode: processed ? '2' : '1',
  });
  const response = await request(
    `${session.base}/api/BatchUploadFeedUrl_trufunding?source=clBatchUpload&data=${encodeURIComponent(query)}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) throw new Error(`Could not list batches (${response.status}).`);
  const data = (await response.json().catch(() => null)) as unknown;
  const rows = Array.isArray(data)
    ? data
    : data && typeof data === 'object'
      ? ((data as { Data?: unknown; data?: unknown }).Data ?? (data as { data?: unknown }).data)
      : null;
  return Array.isArray(rows) ? (rows as PortalBatch[]) : [];
}

/** Create a new empty batch and return it (the portal only answers with a message, so diff the batch list). */
export async function createBatch(session: PortalSession): Promise<PortalBatch> {
  const before = new Set((await listBatches(session)).map((b) => b.BatchUploadId));
  const result = await postJson(session.base, '/api/createBatch', {
    ClientNo: session.clientNo,
    username: session.username,
    code: PORTAL_CODE,
    callmode: 'CreatingBetch',
  });
  if (String(result.StatusResponse) !== '1') {
    throw new Error(String(result.InfoResponse || 'Could not create a batch.'));
  }
  const created = (await listBatches(session)).filter((b) => !before.has(b.BatchUploadId));
  const batch = created.sort((a, b) => b.BatchUploadId - a.BatchUploadId)[0];
  if (!batch) throw new Error('The batch was created but could not be found in the portal.');
  return batch;
}

export async function uploadToBatch(session: PortalSession, batch: PortalBatch, file: File): Promise<void> {
  const form = new FormData();
  form.append('uploadedFile', file, file.name);
  const params = new URLSearchParams({
    user: session.clientNo,
    shipment_number: `BATCH_${batch.BatchNo}`,
    clientKey: String(batch.ClientKey ?? ''),
  });
  const response = await request(`${session.base}/Home/UploadDocuments?${params}`, { method: 'POST', body: form });
  if (!response.ok) throw new Error(`Upload of ${file.name} failed (${response.status}).`);
}

export async function processBatch(session: PortalSession, batch: PortalBatch): Promise<string> {
  const result = await postJson(session.base, '/api/BatchUploadAction', {
    ID: batch.BatchUploadId,
    Action: 'PROCESS',
    code: PORTAL_CODE,
  });
  if (String(result.StatusResponse) !== '1') {
    throw new Error(String(result.InfoResponse || 'The portal could not process the batch.'));
  }
  return String(result.InfoResponse ?? 'Processed');
}

/** The portal sends dates as /Date(1782882000000)/. */
function portalDate(value: unknown): string | null {
  const ms = Number(String(value ?? '').match(/-?\d+/)?.[0]);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 10) : null;
}

const usDate = (d: Date) =>
  `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}`;

/** The same day a year ago, which is where the portal's own invoice search starts. */
const aYearBefore = (now: Date) => new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), now.getUTCDate()));

/** The newest first: by invoice date, then by key. */
const newestFirst = (a: PortalInvoice, b: PortalInvoice) =>
  (b.invoiceDate ?? '').localeCompare(a.invoiceDate ?? '') || b.invoiceKey - a.invoiceKey;

/**
 * Search this client's invoices by invoice number, customer (debtor) name or PO. Open and paid invoices are included.
 * `lastYear` searches from a year ago through today, as the portal's own search page does, and keeps the 100
 * newest. The portal sends the oldest first and a search over all years returns none of the recent invoices
 * that a check of a broker's history needs.
 */
export async function searchInvoices(
  session: PortalSession,
  filter: { invoice?: string; debtorName?: string; poId?: string; lastYear?: boolean }
): Promise<PortalInvoice[]> {
  const invoices = await invoiceRows(session, filter);
  return (filter.lastYear ? invoices.sort(newestFirst) : invoices).slice(0, 100);
}

export interface CarrierBroker {
  name: string;
  invoices: number;
  /** The date of its newest invoice, YYYY-MM-DD. */
  latest: string | null;
}

/**
 * The brokers this client has billed in the last year, most invoices first: the portal's invoice search with only
 * the dates filled in, grouped by the name on the invoice.
 */
export async function listCarrierBrokers(session: PortalSession): Promise<CarrierBroker[]> {
  const found = new Map<string, CarrierBroker>();
  for (const invoice of await lastYearRows(session)) {
    const name = invoice.debtorName.trim();
    if (!name) continue;
    const broker = found.get(name.toUpperCase()) ?? { name, invoices: 0, latest: null };
    broker.invoices += 1;
    if (invoice.invoiceDate && (!broker.latest || invoice.invoiceDate > broker.latest)) broker.latest = invoice.invoiceDate;
    found.set(name.toUpperCase(), broker);
  }
  return [...found.values()].sort((a, b) => b.invoices - a.invoices || a.name.localeCompare(b.name));
}

export interface OpenInvoice {
  invoiceKey: number;
  invoiceNo: string;
  broker: string;
  /** What the invoice was for; the balance is what is still unpaid of it. */
  amount: number;
  balance: number;
  /** YYYY-MM-DD */
  date: string;
}

/** Invoices of the last year that still have a balance (not yet paid in full). */
export async function listOpenInvoices(session: PortalSession): Promise<OpenInvoice[]> {
  return (await lastYearRows(session))
    .filter((i) => i.balance > 0 && i.invoiceDate)
    .map((i) => ({ invoiceKey: i.invoiceKey, invoiceNo: i.invoiceNo, broker: i.debtorName, amount: i.amount, balance: i.balance, date: i.invoiceDate as string }));
}

/** Every invoice of the last year (paid and open) with the dates, balance and broker filled in. */
export async function listLastYearInvoices(session: PortalSession): Promise<PortalInvoice[]> {
  return await lastYearRows(session);
}

/** The portal may cap one list at about this many rows (see findBatch). */
const PORTAL_CAP = 1000;

/** The last year's invoices, and whether the portal sent them all (no search hit its cap). */
export async function listLastYearComplete(session: PortalSession): Promise<{ invoices: PortalInvoice[]; complete: boolean }> {
  const cut = { off: false };
  const invoices = await lastYearRows(session, cut);
  return { invoices, complete: !cut.off };
}

/** Every invoice dated on or after `from`; null when the portal cut the list off, so it cannot be trusted as complete. */
export async function listInvoicesSince(session: PortalSession, from: Date): Promise<PortalInvoice[] | null> {
  const rows = await invoiceRows(session, { lastYear: true }, [from, new Date()]);
  return rows.length < PORTAL_CAP ? rows : null;
}


/**
 * Every invoice of the last year with only the dates filled in. When the portal answers with its cap or more,
 * the list is cut off and the search is repeated for each 3-month window, merged by invoice key.
 */
async function lastYearRows(session: PortalSession, cut: { off: boolean } = { off: false }): Promise<PortalInvoice[]> {
  const now = new Date();
  const whole = await invoiceRows(session, { lastYear: true });
  if (whole.length < PORTAL_CAP) return whole;
  const merged = new Map<number, PortalInvoice>();
  const start = aYearBefore(now);
  const windows: [Date, Date][] = [];
  for (let step = 0; step < 4; step += 1) {
    const from = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + step * 3, start.getUTCDate()));
    const next = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + (step + 1) * 3, start.getUTCDate()));
    const to = step === 3 || next > now ? now : next;
    windows.push([from, to]);
    if (to === now) break;
  }
  for (const rows of await atMost(3, windows, (w) => invoiceRows(session, { lastYear: true }, w))) {
    if (rows.length >= PORTAL_CAP) cut.off = true;
    for (const invoice of rows) merged.set(invoice.invoiceKey, invoice);
  }
  return [...merged.values()];
}

/** Every invoice the portal sends for a search, as it sends them. `window` replaces the dates of `lastYear`. */
async function invoiceRows(
  session: PortalSession,
  filter: { invoice?: string; debtorName?: string; poId?: string; lastYear?: boolean },
  window?: [Date, Date]
): Promise<PortalInvoice[]> {
  const now = new Date();
  const query = JSON.stringify({
    DateFrom: window ? usDate(window[0]) : filter.lastYear ? usDate(aYearBefore(now)) : '01/01/2015',
    DateTo: window ? usDate(window[1]) : filter.lastYear ? usDate(now) : usDate(new Date(now.getTime() + 366 * 24 * 60 * 60 * 1000)),
    invoice: filter.invoice?.trim() ?? '',
    debtorName: filter.debtorName?.trim() ?? '',
    PoId: filter.poId?.trim() ?? '',
    username: session.username,
    token: session.token,
    ClientNo: session.clientNo,
    callmode: 'SEARCH',
    agingmin: 0,
    agingmax: 0,
    showAll: 1,
  });
  const response = await request(
    `${session.base}/api/cl_invoicesUrl_trufunding?source=cl_invoices&data=${encodeURIComponent(query)}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) throw new Error(`Invoice search failed (${response.status}).`);
  const data = (await response.json().catch(() => null)) as unknown;
  if (!Array.isArray(data)) return [];
  return (data as Record<string, unknown>[]).map((row) => ({
    invoiceKey: Number(row.InvoiceKey),
    invoiceNo: String(row.InvoiceNo ?? '').trim(),
    debtorName: String(row.DebtorName ?? '').trim(),
    poId: String(row.PoId ?? '').trim(),
    debtorKey: Number(row.DebtorKey ?? 0),
    amount: Number(row.InvoiceAmt ?? 0),
    balance: Number(row.InvoiceBal ?? 0),
    invoiceDate: portalDate(row.InvoiceDate),
    batchNo: String(row.BatchNo ?? ''),
  }));
}

export interface PortalBroker {
  debtorKey: number;
  name: string;
  mc: string;
  city: string;
  state: string;
  /** As kept in the portal; may be empty or hold several addresses. */
  email: string;
  /** The rest is filled by `completeBroker` from the broker's full FactorSoft record. */
  emails?: string[];
  creditLimit?: number;
  warning?: string;
  notes?: string;
  /** This client's own aging buckets and no-buy reason for the broker; only when asked for. Never shared between carriers. */
  clientAging?: number[];
  clientNoBuy?: string;
}

/** The portal's broker search ("MC Check") by company name. */
export async function searchBrokers(session: PortalSession, company: string): Promise<PortalBroker[]> {
  const data = (await postJson(session.base, '/api/brokersearch_trufunding?source=brokersearch&data=', {
    mc: '',
    company: company.trim(),
    name: '',
    phone: '',
    username: session.username,
    token: session.token,
  })) as unknown;
  if (!Array.isArray(data)) return [];
  const text = (value: unknown) => String(value ?? '').trim();
  return (data as Record<string, unknown>[]).slice(0, 50).map((row) => ({
    debtorKey: Number(row.DebtorKey ?? 0),
    name: text(row.company),
    mc: text(row.MC),
    city: text(row.city),
    state: text(row.st),
    email: text(row.email),
  }));
}

export function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Largest file the portal's own invoice upload accepts in one call. */
export const MAX_INVOICE_IMAGE_BYTES = 16 * 1024 * 1024;

/** Same call as the "Upload images" button on an invoice page. */
export async function uploadInvoiceImage(
  session: PortalSession,
  invoiceKey: number,
  file: File
): Promise<Record<string, unknown>> {
  const result = await postJson(
    session.base,
    INVOICE_IMAGE_PATH,
    invoiceImageBody(session, invoiceKey, {
      name: file.name,
      type: file.type,
      base64: base64(new Uint8Array(await file.arrayBuffer())),
    })
  );
  if (String(result.StatusResponse) !== '1') {
    throw new Error(String(result.InfoResponse || `The portal rejected ${file.name}.`));
  }
  return result;
}

export type PortalInvoiceFile = PortalDocument;

/**
 * Documents attached to an invoice, as the invoice page lists them. With `strict`, an answer that is not a
 * list is an error instead of "no documents", for callers that count them. To download them, use
 * `reachableInvoiceFiles`, which checks the addresses.
 */
export async function listInvoiceFiles(
  session: PortalSession,
  invoiceKey: number,
  strict = false
): Promise<PortalInvoiceFile[]> {
  const query = JSON.stringify({
    InvoiceKey: invoiceKey,
    username: session.username,
    token: session.token,
    ClientNo: session.clientNo,
  });
  const response = await request(
    `${session.base}/api/invoicesdetailsImagesUrl_trufunding?source=invoicedetailsimages&data=${encodeURIComponent(query)}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) throw new Error(`Could not list the invoice documents (${response.status}).`);
  const data = (await response.json().catch(() => null)) as unknown;
  if (!Array.isArray(data)) {
    if (strict) throw new Error('The portal did not return the invoice document list.');
    return [];
  }

  const files: PortalInvoiceFile[] = [];
  for (const row of data as Record<string, unknown>[]) {
    const fileName = String(row.FileName ?? '').trim();
    const { url, altUrl } = fileAddresses(String(row.TmpPath ?? ''));
    if (!fileName || !inTmpImages(session, url)) continue;
    files.push({
      imageKey: Number(row.ImageKey),
      fileName,
      url,
      ...(altUrl && inTmpImages(session, altUrl) ? { altUrl } : {}),
    });
  }
  return files;
}

/** Only fetch files from the portal's own TMP_Images folder. */
function inTmpImages(session: PortalSession, url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.origin === session.base && parsed.pathname.startsWith('/TMP_Images/');
  } catch {
    return false;
  }
}

/**
 * The merged PDF behind the invoice icon on the portal's invoice page, or null when the invoice has none.
 * The address carries the session token, and so does the lookup's, so neither is ever put in an error.
 */
async function invoicePreview(session: PortalSession, invoiceKey: number): Promise<{ id: number; url: string } | null> {
  let data: unknown;
  try {
    data = await portalGet(session, 'invoicesdetailsUrl_trufunding', 'invoicedetails', {
      InvoiceKey: invoiceKey,
      username: session.username,
      token: session.token,
      ClientNo: session.clientNo,
    });
  } catch {
    data = null;
  }
  if (!Array.isArray(data)) throw new Error('the portal did not answer when asked for it');
  // The portal's page keeps the last row's.
  const id = Number((data.at(-1) as Record<string, unknown> | undefined)?.FilePreviewId ?? 0);
  if (!Number.isInteger(id) || id <= 0) return null;
  const query = new URLSearchParams({ file: String(id), user: session.username, token: session.token });
  return { id, url: `${REPORT_FILE_URL}?${query}` };
}

/**
 * The invoice's documents at addresses that answer. When a file is missing, the portal's merged PDF stands
 * in for all of them.
 */
export async function reachableInvoiceFiles(
  session: PortalSession,
  invoiceKey: number,
  invoiceNo: string
): Promise<PortalInvoiceFile[]> {
  return await reachableDocuments(await listInvoiceFiles(session, invoiceKey), invoiceNo, {
    status: async (url) => (await request(url, { method: 'HEAD', headers: { Accept: '*/*' } })).status,
    preview: () => invoicePreview(session, invoiceKey),
  });
}

/** Largest document the app will relay in one download. */
export const MAX_DOWNLOAD_BYTES = 40 * 1024 * 1024;

export async function fetchInvoiceFile(file: PortalInvoiceFile): Promise<Uint8Array> {
  if (file.problem) throw new Error(file.problem);
  if (file.merged) return await fetchMergedFile(file);
  const response = await request(file.url, { headers: { Accept: '*/*' } });
  if (!response.ok) throw new Error(`The portal could not send ${file.fileName} (${response.status}).`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MAX_DOWNLOAD_BYTES) throw new Error(`${file.fileName} is larger than 40 MB.`);
  return bytes;
}

async function fetchMergedFile(file: PortalInvoiceFile): Promise<Uint8Array> {
  let status = 0;
  let bytes = new Uint8Array();
  try {
    const response = await request(file.url, { headers: { Accept: '*/*' }, redirect: 'manual' });
    status = response.status;
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    // The network error's own text would hold the address, with the session token in it.
    throw new Error(`${MERGED_FAILED}: the portal could not be reached.`);
  }
  if (status !== 200) throw new Error(`${MERGED_FAILED} (${status}).`);
  const pdf = pdfOnly(bytes);
  if (!pdf) throw new Error(`${MERGED_FAILED}: it did not send a PDF.`);
  if (pdf.length > MAX_DOWNLOAD_BYTES) throw new Error(`${file.fileName} is larger than 40 MB.`);
  return pdf;
}

export interface PortalNoaDocument {
  docKey: number;
  description: string;
  fileName: string;
  url: string;
  /** When the portal received it (milliseconds), 0 if unknown. */
  droppedAt: number;
}

/** The client's Notice of Assignment documents from the portal's Documents page, newest first. */
export async function listNoaDocuments(session: PortalSession): Promise<PortalNoaDocument[]> {
  const query = JSON.stringify({ username: session.username, token: session.token, ClientNo: session.clientNo });
  const response = await request(
    `${session.base}/api/documents_trufunding?source=getcliendocs&data=${encodeURIComponent(query)}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) throw new Error(`Could not list the portal documents (${response.status}).`);
  const data = (await response.json().catch(() => null)) as unknown;
  if (!Array.isArray(data)) throw new Error('The portal did not return its document list.');

  const isNoa = (text: string) => /(^|[^a-z])noa([^a-z]|$)|notice of assignment/i.test(text);
  const found: PortalNoaDocument[] = [];
  for (const row of data as Record<string, unknown>[]) {
    const description = String(row.Descr ?? '').trim();
    const fileName = String(row.FileName ?? '').trim();
    if (row.DeleteDate || !(isNoa(description) || isNoa(fileName))) continue;
    const url = String(row.url ?? '').trim().replace(/^http:\/\//i, 'https://');
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    // Only fetch files from the portal's own TMP_Images folder.
    if (parsed.origin !== session.base || !parsed.pathname.startsWith('/TMP_Images/')) continue;
    found.push({
      docKey: Number(row.DocHdrKey),
      description: description || fileName,
      fileName: fileName || 'NOA.pdf',
      url,
      droppedAt: Number(/\d+/.exec(String(row.DropDate ?? ''))?.[0] ?? 0),
    });
  }
  return found.sort((a, b) => b.droppedAt - a.droppedAt || b.docKey - a.docKey);
}

export interface PortalBatchSummary {
  transKey: number;
  batchNo: number;
  postDate: string | null;
  checkAmount: number;
  status: string;
  invoiceCount: number;
}

export interface PortalBatchInvoice {
  invoiceKey: number;
  invoiceNo: string;
  customer: string;
  amount: number;
  /** The load / PO number the system has on the invoice, when the batch listing carries it (empty when it does not). */
  po: string;
}

async function scheduleRows(session: PortalSession, from: string, to: string): Promise<Record<string, unknown>[]> {
  const query = JSON.stringify({
    DateFrom: from,
    DateTo: to,
    username: session.username,
    token: session.token,
    ClientNo: session.clientNo,
    callmode: 'SCHEDULE',
  });
  const response = await request(
    `${session.base}/api/purchasedschedule_trufunding?source=purchasedschedule&data=${encodeURIComponent(query)}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) throw new Error(`Could not look up the batch (${response.status}).`);
  const data = (await response.json().catch(() => null)) as unknown;
  return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}

/** Find a purchase batch (the portal's "BatchNo") for this client. The portal caps a list at 1000 rows, so look year by year if needed. */
export async function findBatch(session: PortalSession, batchNo: number): Promise<PortalBatchSummary | null> {
  const now = new Date();
  const windows: [string, string][] = [['01/01/2015', usDate(new Date(now.getTime() + 366 * 24 * 60 * 60 * 1000))]];
  for (let year = now.getUTCFullYear() + 1; year >= 2015; year -= 1) windows.push([`01/01/${year}`, `12/31/${year}`]);

  for (const [from, to] of windows) {
    const rows = await scheduleRows(session, from, to);
    const hit = rows.find((r) => Number(r.BatchNo) === batchNo);
    if (hit) {
      return {
        transKey: Number(hit.TransKey),
        batchNo: Number(hit.BatchNo),
        postDate: portalDate(hit.PostDate),
        checkAmount: Number(hit.CheckAmt ?? 0),
        status: String(hit.TransStatus ?? ''),
        invoiceCount: Number(hit.NumberOfInvoices ?? 0),
      };
    }
    // A list under the cap holds everything in its window, so older windows need no further search.
    if (rows.length < 1000 && from === windows[0][0]) break;
  }
  return null;
}

/**
 * The batches purchased on one day (YYYY-MM-DD, the portal's own posting date), each with its status. The portal is
 * asked for the day before and after as well and the answer is cut to the day, so it does not matter whether its
 * date range includes the ends.
 */
export async function listBatchesOn(session: PortalSession, isoDate: string): Promise<PortalBatchSummary[]> {
  const day = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(day) || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) throw new Error('That is not a date.');
  const DAY = 24 * 60 * 60 * 1000;
  const found = new Map<number, PortalBatchSummary>();
  for (const hit of await scheduleRows(session, usDate(new Date(day - DAY)), usDate(new Date(day + DAY)))) {
    const transKey = Number(hit.TransKey);
    if (!Number.isFinite(transKey) || portalDate(hit.PostDate) !== isoDate) continue;
    found.set(transKey, {
      transKey,
      batchNo: Number(hit.BatchNo),
      postDate: isoDate,
      checkAmount: Number(hit.CheckAmt ?? 0),
      status: String(hit.TransStatus ?? '').trim(),
      invoiceCount: Number(hit.NumberOfInvoices ?? 0),
    });
  }
  return [...found.values()].sort((a, b) => a.batchNo - b.batchNo);
}

/** Every purchased batch posted in the last `days` days, read in 90-day windows so no list reaches the portal's 1000-row cap. */
export async function listRecentBatches(session: PortalSession, days: number): Promise<PortalBatchSummary[]> {
  const DAY = 24 * 60 * 60 * 1000;
  const end = Date.now();
  const found = new Map<number, PortalBatchSummary>();
  const starts: number[] = [];
  for (let from = end - days * DAY; from < end; from += 90 * DAY) starts.push(from);
  const windows = await atMost(3, starts, (from) => scheduleRows(session, usDate(new Date(from)), usDate(new Date(Math.min(end, from + 90 * DAY)))));
  for (const rows of windows) {
    for (const hit of rows) {
      const postDate = portalDate(hit.PostDate);
      const transKey = Number(hit.TransKey);
      if (!postDate || !Number.isFinite(transKey)) continue;
      found.set(transKey, {
        transKey,
        batchNo: Number(hit.BatchNo),
        postDate,
        checkAmount: Number(hit.CheckAmt ?? 0),
        status: String(hit.TransStatus ?? ''),
        invoiceCount: Number(hit.NumberOfInvoices ?? 0),
      });
    }
  }
  return [...found.values()];
}

export async function listBatchInvoices(session: PortalSession, transKey: number): Promise<PortalBatchInvoice[]> {
  const query = JSON.stringify({
    TransKey: String(transKey),
    username: session.username,
    token: session.token,
    ClientNo: session.clientNo,
  });
  const response = await request(
    `${session.base}/api/purchasedscheduledetails_trufunding?source=purchasedscheduledetails&data=${encodeURIComponent(query)}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) throw new Error(`Could not list the batch invoices (${response.status}).`);
  const data = (await response.json().catch(() => null)) as unknown;
  if (!Array.isArray(data)) return [];
  return (data as Record<string, unknown>[]).map((row) => ({
    invoiceKey: Number(row.InvoiceKey),
    invoiceNo: String(row.InvNo ?? '').trim(),
    customer: String(row.Name ?? '').trim(),
    amount: Number(row.Amt ?? 0),
    // The listing's own name for the PO is not documented: take the first of the names the portal uses elsewhere.
    po: String(row.PoId ?? row.PoNo ?? row.PONo ?? row.PoNumber ?? row.PO ?? row.PoNum ?? '').trim(),
  }));
}

// ---- revised invoices: create in the portal, list what is waiting, remove, process ----

export interface PortalInvoiceInput {
  invoiceInputId: number;
  invoiceNo: string;
  poNo: string;
  amount: number;
  broker: string;
  status: string;
}

/** Invoices created in the portal that have not been processed yet (the make-schedule list). */
export async function listPendingInvoiceInputs(session: PortalSession): Promise<PortalInvoiceInput[]> {
  const query = JSON.stringify({
    InvoiceInputId: 0,
    username: session.username,
    token: session.token,
    ClientNo: session.clientNo,
    CallMode: '1',
  });
  const response = await request(
    `${session.base}/api/InvoiceInputFeedUrl_trufunding?source=clInvoiceInput&data=${encodeURIComponent(query)}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) throw new Error(`Could not read the schedule list (${response.status}).`);
  const data = (await response.json().catch(() => null)) as unknown;
  if (!Array.isArray(data)) return [];
  return (data as Record<string, unknown>[]).map((row) => ({
    invoiceInputId: Number(row.InvoiceInputId),
    invoiceNo: String(row.Inv_Id ?? '').trim(),
    poNo: String(row.Po_No ?? '').trim(),
    amount: Number(row.InvAmt ?? 0),
    broker: String(row.DebName ?? '').trim(),
    status: String(row.StatusInvoice ?? ''),
  }));
}

async function portalGet(session: PortalSession, path: string, source: string, query: Record<string, unknown>) {
  const response = await request(
    `${session.base}/api/${path}?source=${source}&data=${encodeURIComponent(JSON.stringify(query))}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) throw new Error(`The portal could not answer (${response.status}).`);
  return (await response.json().catch(() => null)) as unknown;
}

/** The client's own details, as the create-invoice page loads them. */
export async function clientDetails(session: PortalSession): Promise<{ clientKey: number; name: string }> {
  const data = await portalGet(session, 'ClientInfo_trufunding', 'GETCLIENIFO', {
    username: session.username,
    token: session.token,
    ClientNo: session.clientNo,
  });
  const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  if (!row || !row.ClientKey) throw new Error('Could not read the client details from the portal.');
  return { clientKey: Number(row.ClientKey), name: String(row.Name ?? '') };
}

/** The broker's address, as the create-invoice page builds it. */
export async function debtorAddress(session: PortalSession, debtorKey: number): Promise<{ name: string; addr1: string; addr2: string }> {
  const { name, addr1, addr2 } = await debtorRecord(session, debtorKey);
  return { name, addr1, addr2 };
}

/** Everything FactorSoft holds for a broker: addresses, emails, credit limit, no-buy flag, notes. */
export async function debtorRecord(session: PortalSession, debtorKey: number): Promise<DebtorRecord> {
  const data = await portalGet(session, 'debtorinfo_trufunding', 'getdebtorinfo', {
    DebtorKey: debtorKey,
    username: session.username,
    token: session.token,
    ClientNo: session.clientNo,
  });
  const record = readDebtorRecord(data);
  if (!record) throw new Error('Could not read the broker details from the portal.');
  return record;
}

/** Only this client's own figures for a broker: aging buckets (1-15, 16-30, 31-45, 46-60, 61+ days) and its no-buy reason. */
export async function debtorAging(session: PortalSession, debtorKey: number): Promise<{ aging: number[]; noBuy: string }> {
  const record = await debtorRecord(session, debtorKey);
  return { aging: record.clientAging, noBuy: record.clientNoBuy };
}

/**
 * A broker from the portal's search, completed from its full FactorSoft record: all of its addresses (the search
 * holds only the first), credit limit and no-buy flag. When the full record cannot be read, the search row stands.
 * `stored` is the record an earlier carrier of the same run already read: it is reused, so FactorSoft is asked for
 * the full record once per run. The result carries this client's own aging when `withAging` is set.
 */
export async function completeBroker(
  session: PortalSession,
  broker: PortalBroker,
  opts: { stored?: StoredBroker | null; withAging?: boolean } = {}
): Promise<{ broker: PortalBroker; fresh: StoredBroker | null }> {
  if (!broker.debtorKey) return { broker, fresh: null };
  const reuse = isRecordFresh(opts.stored) ? (opts.stored as StoredBroker) : null;
  if (reuse) {
    const own = opts.withAging ? await debtorAging(session, broker.debtorKey).catch(() => undefined) : undefined;
    return { broker: { ...withStored(broker, reuse), clientAging: own?.aging, clientNoBuy: own?.noBuy }, fresh: null };
  }
  const record = await debtorRecord(session, broker.debtorKey).catch(() => null);
  if (!record) return { broker, fresh: null };
  const fresh = storedFrom(record);
  const own = opts.withAging ? { clientAging: record.clientAging, clientNoBuy: record.clientNoBuy } : {};
  return { broker: { ...withStored(broker, fresh), ...own }, fresh };
}

const usDateToday = () => {
  const d = new Date();
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
};

export interface CreatedRevisedInvoice {
  invoiceInputId: number;
  newInvoiceNo: string;
  poNo: string;
  broker: string;
}

/**
 * Create the revised invoice exactly as the portal's "create invoice" page does: same broker, the PO and
 * invoice number with an R added, and one line for the difference amount.
 */
export async function createRevisedInvoice(
  session: PortalSession,
  original: PortalInvoice,
  amount: number,
  description: string,
  newInvoiceNo: string,
  poNo: string
): Promise<CreatedRevisedInvoice> {
  if (!original.debtorKey) throw new Error('The invoice has no broker on file, so it cannot be revised here.');
  const [client, debtor] = await Promise.all([clientDetails(session), debtorAddress(session, original.debtorKey)]);
  const broker = debtor.name || original.debtorName;

  const header = {
    Inv_id: newInvoiceNo,
    Inv_Date: usDateToday(),
    Po_No: poNo,
    InvAmt: amount,
    DebName: broker,
    Addr1: debtor.addr1,
    Addr2: debtor.addr2,
    ClientKey: client.clientKey,
    ShipmentNum: '',
    UserName: session.username,
    DebtorKey: original.debtorKey,
    Name: client.name,
  };
  const result = await postJson(session.base, '/api/CreateInvoice', {
    Master: JSON.stringify(header),
    Details: JSON.stringify([{ Description: description, Amount: amount, Qyt: 1 }]),
    GeneratePDF: JSON.stringify([
      {
        ClientKey: client.clientKey,
        username: session.username,
        ClientNo: session.clientNo,
        callmode: 'PRINT',
        token: session.token,
      },
    ]),
  });
  // The portal answers "2" when it refuses the invoice.
  if (String(result.StatusResponse) === '2') {
    throw new Error(String(result.InfoResponse || 'The portal did not create the invoice.'));
  }

  let invoiceInputId = parseInt(String(result.ExtraInfoResponse ?? ''), 10);
  if (!Number.isFinite(invoiceInputId)) {
    const pending = await listPendingInvoiceInputs(session);
    const match = pending
      .filter((p) => p.invoiceNo === newInvoiceNo)
      .sort((a, b) => b.invoiceInputId - a.invoiceInputId)[0];
    if (!match) throw new Error('The invoice may have been created, but it could not be found in the portal.');
    invoiceInputId = match.invoiceInputId;
  }
  return { invoiceInputId, newInvoiceNo, poNo, broker };
}

/** Delete an unprocessed invoice, like the delete button on the schedule page. */
export async function deleteInvoiceInput(session: PortalSession, invoiceInputId: number): Promise<void> {
  const result = await postJson(session.base, '/api/deleteInvoice', { InvoiceInputId: invoiceInputId });
  if (String(result.StatusResponse) !== '1') {
    throw new Error(String(result.InfoResponse || 'The portal could not remove the invoice.'));
  }
}

/** Submit the chosen invoices for processing, like the Process button on the schedule page. */
export async function createSchedule(session: PortalSession, invoiceInputIds: number[]): Promise<string> {
  const shipmentNum = Math.floor(Date.now() / 1000);
  const rows = invoiceInputIds.map((id) => JSON.stringify({ InvoiceInputId: id, ShipmentNum: shipmentNum }));
  const result = await postJson(session.base, '/api/createschedule', rows as unknown as Record<string, unknown>);
  if (String(result.StatusResponse) !== '1') {
    throw new Error(String(result.InfoResponse || 'The portal could not process the invoices.'));
  }
  return String(result.InfoResponse ?? 'Processed');
}

/**
 * Names of the documents already attached to an unprocessed (created) invoice. With `strict`, a list that
 * cannot be read is an error instead of "no documents".
 */
export async function listInvoiceInputFiles(
  session: PortalSession,
  invoiceInputId: number,
  strict = false
): Promise<string[]> {
  const unreadable = (): string[] => {
    if (strict) throw new Error('The portal did not return the document list of that invoice.');
    return [];
  };
  const query = JSON.stringify({
    InvoiceInputId: invoiceInputId,
    username: session.username,
    token: session.token,
    ClientNo: session.clientNo,
    CallMode: 'CREATESCHEDULE_UNPROCESSED',
  });
  const response = await request(
    `${session.base}/api/InvoiceInputFeedUrl_trufunding?source=clInvoiceInput&data=${encodeURIComponent(query)}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) return unreadable();
  const data = (await response.json().catch(() => null)) as unknown;
  if (!Array.isArray(data)) return unreadable();
  const row = (data as Record<string, unknown>[]).find((r) => Number(r.InvoiceInputId) === invoiceInputId);
  if (!row) return unreadable();
  const images = Array.isArray(row.Invoice_LIST_images) ? (row.Invoice_LIST_images as Record<string, unknown>[]) : [];
  return images.map((i) => String(i.FileName ?? '')).filter(Boolean);
}

/** Attach documents to a created invoice, one request per file, like the create-invoice page's upload. */
export async function uploadToInvoiceInput(session: PortalSession, invoiceInputId: number, files: File[]): Promise<void> {
  const shipmentNum = Math.floor(Date.now() / 1000);
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const document = { name: file.name, type: file.type, base64: base64(new Uint8Array(await file.arrayBuffer())) };
    const result = await postJson(
      session.base,
      INVOICE_INPUT_PATH,
      invoiceInputBody(session, invoiceInputId, shipmentNum, document, i + 1, files.length)
    );
    if (String(result.StatusResponse) !== '1') {
      throw new Error(String(result.InfoResponse || `The portal rejected ${file.name}.`));
    }
  }
}

// --- Client Analysis figures ---

export interface PortalAnalysisSnapshot {
  arBalance: number;
  cashReserves: number;
  /** What the portal reports; often 0 even when reserves are held, so the app can estimate it. */
  escrowReserves: number;
  totalLoan: number;
  advancedBalance: number;
  creditLimit: number;
  topDebtors: { name: string; balance: number }[];
}

const analysisNumber = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

async function analysisGet(session: PortalSession, path: string, query: Record<string, unknown>): Promise<unknown> {
  const response = await request(`${session.base}${path}&data=${encodeURIComponent(JSON.stringify(query))}`, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`The portal could not give its figures (${response.status}).`);
  return (await response.json().catch(() => null)) as unknown;
}

const summaryQuery = (session: PortalSession, from: string, to: string) => ({
  DateFrom: from,
  DateTo: to,
  username: session.username,
  token: session.token,
  ClientNo: session.clientNo,
});

async function clientSummary(session: PortalSession, from: string, to: string): Promise<Record<string, unknown>> {
  const data = await analysisGet(
    session,
    '/api/clientSummaryDetails_trufunding?source=CLIENTSUMMARYDETAIL',
    summaryQuery(session, from, to)
  );
  const row = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  if (!row) throw new Error('The portal sent no client summary.');
  return row;
}

/** Where the client stands right now: balances, reserves, credit limit and the largest debtors. */
export async function getAnalysisSnapshot(session: PortalSession): Promise<PortalAnalysisSnapshot> {
  const row = await clientSummary(session, '01.01.1900', '01.01.2900');
  const debtors = await analysisGet(
    session,
    '/api/clientsummarypite_trufunding?source=getconcetrationtopx',
    summaryQuery(session, '01.01.1900', '01.01.2900')
  );
  const topDebtors = (Array.isArray(debtors) ? (debtors as Record<string, unknown>[]) : [])
    .filter((d) => Number(d.RowType) === 0)
    .map((d) => ({ name: String(d.CustName ?? '').trim(), balance: analysisNumber(d.Balance) }))
    .filter((d) => d.name);
  return {
    arBalance: analysisNumber(row.ARbalance),
    cashReserves: analysisNumber(row.CashReserves),
    escrowReserves: analysisNumber(row.ReserveEscrow),
    totalLoan: analysisNumber(row.Balance),
    advancedBalance: analysisNumber(row.AdvancedBalance),
    creditLimit: analysisNumber(row.TotalCreditLimit),
    topDebtors,
  };
}

export interface PortalMonthFigures {
  sales: number;
  invoiceCount: number;
  collections: number;
  /** CBAMT, ChargeBackAmt2 and GiveBackAmt as the portal reports them for the month. */
  chargebacks: number;
  chargebacksOther: number | null;
  giveBacks: number;
}

/** A month's sales (what the portal calls Purchase), invoice count and the amounts that make up dilution. */
export async function getMonthFigures(session: PortalSession, year: number, month: number): Promise<PortalMonthFigures> {
  const mm = String(month).padStart(2, '0');
  const last = String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0');
  const row = await clientSummary(session, `${mm}.01.${year}`, `${mm}.${last}.${year}`);

  const schedules = await analysisGet(session, '/api/purchasedschedule_trufunding?source=purchasedschedule', {
    DateFrom: `${mm}/01/${year}`,
    DateTo: `${mm}/${last}/${year}`,
    username: session.username,
    token: session.token,
    ClientNo: session.clientNo,
    callmode: 'SCHEDULE',
  });
  const invoiceCount = (Array.isArray(schedules) ? (schedules as Record<string, unknown>[]) : []).reduce(
    (sum, s) => sum + analysisNumber(s.NumberOfInvoices),
    0
  );
  return {
    sales: analysisNumber(row.Purchase),
    invoiceCount,
    collections: analysisNumber(row.Collections),
    chargebacks: analysisNumber(row.CBAMT),
    chargebacksOther: row.ChargeBackAmt2 == null ? null : analysisNumber(row.ChargeBackAmt2),
    giveBacks: analysisNumber(row.GiveBackAmt),
  };
}

/**
 * A/R balance at the close of a day. The portal gives the balance at the start of a day, so the close of
 * day D is the start of D+1 (checked: averaging these over a month gives the report's Average Balance).
 */
export async function getEndOfDayBalance(session: PortalSession, isoDay: string): Promise<number | null> {
  const next = new Date(Date.UTC(Number(isoDay.slice(0, 4)), Number(isoDay.slice(5, 7)) - 1, Number(isoDay.slice(8, 10)) + 1));
  const from = `${String(next.getUTCMonth() + 1).padStart(2, '0')}.${String(next.getUTCDate()).padStart(2, '0')}.${next.getUTCFullYear()}`;
  const row = await clientSummary(session, from, '01.01.2900');
  return row.ARbalanceBegin == null ? null : analysisNumber(row.ARbalanceBegin);
}

/** Closing A/R balances for several days, a few at a time. A day the portal cannot answer is left out. */
export async function getBalanceHistory(session: PortalSession, days: string[]): Promise<{ day: string; balance: number }[]> {
  const found: { day: string; balance: number }[] = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < days.length) {
      const day = days[cursor];
      cursor += 1;
      try {
        const balance = await getEndOfDayBalance(session, day);
        if (balance != null) found.push({ day, balance });
      } catch {
        // Leave this day out; the next run tries again.
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return found.sort((a, b) => a.day.localeCompare(b.day));
}

// --- Client reserves ---

/** The portal's own Reserve Report page: every reserve movement between two days (MM/DD/YYYY), oldest first. */
export async function getReserveReport(session: PortalSession, fromUs: string, toUs: string): Promise<unknown[]> {
  const data = await portalGet(session, 'reservereport_trufunding', 'reservereport', {
    DateFrom: fromUs,
    DateTo: toUs,
    BatchNo: '0',
    username: session.username,
    token: session.token,
    ClientNo: session.clientNo,
  });
  return Array.isArray(data) ? data : [];
}

export interface PortalInvoiceNote {
  date: string | null;
  note: string;
  response: string;
  /** Who wrote the note, when the portal says (its field name is a guess, so this may be empty). */
  by: string;
}

/** Who wrote a note (the portal's "By" column); only the field names the portal is known to use, never a guess. */
function noteAuthor(row: Record<string, unknown>): string {
  const known = ['UserKey', 'By', 'EnteredBy', 'UserName', 'CreatedBy', 'AddedBy', 'WhoName', 'User', 'NoteBy', 'NoteUser', 'ByUser', 'Author'];
  for (const k of known) {
    const v = String(row[k] ?? '').trim();
    if (v && !/^\d+$/.test(v)) return v;
  }
  return '';
}

/** The notes written on an invoice in the portal (the Notes tab of its details page), oldest first. */
export async function getInvoiceNotes(session: PortalSession, invoiceKey: number): Promise<PortalInvoiceNote[]> {
  const data = await portalGet(session, 'invoicesdetailsNotesUrl_trufunding', 'invoicedetailsnotes', {
    InvoiceKey: invoiceKey,
    username: session.username,
    token: session.token,
    ClientNo: session.clientNo,
  });
  if (!Array.isArray(data)) return [];
  return (data as Record<string, unknown>[])
    .map((row) => ({
      date: portalDate(row.WhenDate),
      note: String(row.Notes ?? '').trim(),
      response: String(row.Response ?? '').trim(),
      by: noteAuthor(row),
    }))
    .filter((n) => n.note || n.response)
    .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
}

/** The broker's load / PO number for an invoice, looked up by invoice number (blank when the portal has none). */
export async function findLoadNumber(session: PortalSession, invoiceNo: string): Promise<string> {
  const matches = await searchInvoices(session, { invoice: invoiceNo });
  // Only an exact invoice number counts: the portal's search also answers with near matches.
  const exact = matches.find((m) => m.invoiceNo.toLowerCase() === invoiceNo.trim().toLowerCase());
  return exact?.poId ?? '';
}
