import { getSupabase } from '@/lib/supabase';
import { createDocumentCache, type DocumentQuery, type DocumentRef, type ListedDocument } from './documentCache';
import type { DayBatch } from './batchMonitor';
import { fetchFromRelay } from './fileRelay';
import { fetchMergedPdf, MERGED_NOTE } from './portalDocuments';
import { sendToRelay } from './relayUpload';
import { prepareForPortal } from './shrinkForPortal';

export interface PortalAccount {
  id: number;
  /** The client (Clients tab) this login belongs to. */
  client_id: number | null;
  /** False for logins saved by another team: they can be used to upload, not changed. */
  can_edit: boolean;
  /** The team whose client this is (its owner id and name), when the server sends it. */
  team_id?: string;
  team?: string;
  label: string;
  portal_url: string;
  username: string;
}

export interface PortalUploadLogEntry {
  id: number;
  account_label: string;
  batch_no: string | null;
  file_names: string[];
  processed: boolean;
  /** `pending`: sent through the file relay, with no confirmed result. */
  status: 'success' | 'failed' | 'pending';
  message: string | null;
  uploaded_by: string | null;
  created_at: string;
}

export interface PortalBatchOption {
  id: number;
  batch_no: string;
  note: string;
}

export interface PortalInvoice {
  invoiceKey: number;
  invoiceNo: string;
  debtorName: string;
  poId: string;
  debtorKey?: number;
  amount: number;
  balance: number;
  invoiceDate: string | null;
  batchNo: string;
}

export interface PortalPurchaseBatch {
  trans_key: number;
  batch_no: number;
  post_date: string | null;
  check_amount: number;
  status: string;
}

export interface PortalBatchInvoiceRow {
  invoice_key: number;
  invoice_no: string;
  customer: string;
  amount: number;
}

export interface PortalUploadOverview {
  accounts: PortalAccount[];
  log: PortalUploadLogEntry[];
  /** Only the account owner may add or remove saved logins. */
  canManage: boolean;
}

export const DEFAULT_PORTAL_URL = 'https://clients.trufunding.net';

async function errorMessage(error: unknown): Promise<string | null> {
  const ctx = (error as { context?: Response })?.context;
  if (!ctx || typeof ctx.clone !== 'function') return null;
  try {
    const body = (await ctx.clone().json()) as { error?: unknown };
    return typeof body.error === 'string' ? body.error : null;
  } catch {
    return null;
  }
}

async function call<T>(body: Record<string, unknown> | FormData): Promise<T> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('portal-upload', { body });
  const payload = data as (T & { error?: string }) | null;
  if (payload?.error) throw new Error(payload.error);
  if (error) throw new Error((await errorMessage(error)) ?? UNREACHABLE);
  return payload as T;
}

export const fetchPortalUploads = () => call<PortalUploadOverview>({ action: 'list' });

export const savePortalAccount = (input: {
  id?: number;
  client_id?: number;
  label: string;
  username: string;
  password?: string;
  portal_url?: string;
  /** Super admin: set the login up for this team (its owner id). */
  asOwner?: string;
}) => call<{ account: PortalAccount }>({ action: 'save', ...input });

export const deletePortalAccount = (id: number) => call<{ ok: true }>({ action: 'delete', id });

export const fetchPortalBatches = (accountId: number) =>
  call<{ batches: PortalBatchOption[] }>({ action: 'batches', accountId });

export function uploadToPortal(input: {
  accountId: number;
  batchId: 'new' | number;
  process: boolean;
  files: File[];
}) {
  const form = new FormData();
  form.append('action', 'upload');
  form.append('accountId', String(input.accountId));
  form.append('batchId', String(input.batchId));
  form.append('process', String(input.process));
  for (const file of input.files) form.append('files', file, file.name);
  return call<{ batch_no: string; processed: boolean; message: string }>(form);
}

export const searchPortalInvoices = (input: {
  accountId: number;
  invoice?: string;
  debtorName?: string;
  poId?: string;
  /** Only the last year (today back to the same day last year), newest first. Needs the updated function. */
  lastYear?: boolean;
}) => call<{ invoices: PortalInvoice[] }>({ action: 'invoice_search', ...input });

export interface InvoiceHeader {
  carrierName: string;
  debtorName: string;
  debtorAddress: string;
}

/** The client's name and the broker's address for one invoice, for the generated invoice PDF. Needs the updated function. */
export const fetchInvoiceHeader = (input: { accountId: number; invoice: PortalInvoice }) =>
  call<InvoiceHeader>({
    action: 'invoice_header',
    accountId: input.accountId,
    invoiceKey: input.invoice.invoiceKey,
    invoiceNo: input.invoice.invoiceNo,
  });

export interface CarrierBroker {
  name: string;
  invoices: number;
  /** The date of its newest invoice, YYYY-MM-DD. */
  latest: string | null;
}

/** The brokers this client billed in the last year, most invoices first. Needs the updated function. */
export const fetchCarrierBrokers = async (accountId: number) =>
  (await call<{ brokers: CarrierBroker[] }>({ action: 'carrier_brokers', accountId })).brokers;

const UNREACHABLE = 'The upload service is not reachable.';

/**
 * Send one file to the portal through the file relay. Null when the relay is not on for uploads, and the
 * caller then uploads through the function. The file is sent once and never again by itself.
 */
async function uploadThroughRelay<T>(
  accountId: number,
  prepare: Record<string, unknown>,
  file: File
): Promise<T | null> {
  let plan: { relay: boolean; url: string; ticket: string; job: string };
  try {
    plan = await call({
      ...prepare,
      accountId,
      fileName: file.name,
      fileType: file.type,
      fileSize: file.size,
    });
  } catch (err) {
    // A function from before the relay uploads; nothing has been sent.
    if (err instanceof Error && err.message === 'Unknown action.') return null;
    throw err;
  }
  if (!plan.relay) return null;

  let receipt: string | undefined;
  let problem: string | undefined;
  try {
    receipt = (await sendToRelay(plan.url, plan.ticket, file)).receipt;
  } catch (err) {
    problem = err instanceof Error ? err.message : 'The upload failed.';
  }
  // Asking for the result again is safe: it only checks, and never sends the file.
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call<T>({ action: 'upload_finish', accountId, job: plan.job, receipt, problem });
    } catch (err) {
      if (!(err instanceof Error) || err.message !== UNREACHABLE) throw err;
      if (attempt === 3) {
        throw new Error('The upload could not be confirmed. Check the invoice in the portal before trying again.');
      }
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
}

export async function uploadInvoiceFiles(input: { accountId: number; invoice: PortalInvoice; files: File[] }) {
  const prepared = await prepareForPortal(input.files);
  type Uploaded = { invoice_no: string; message: string; debug?: unknown };
  let result =
    prepared.files.length === 1
      ? await uploadThroughRelay<Uploaded>(
          input.accountId,
          {
            action: 'invoice_upload_prepare',
            invoiceKey: input.invoice.invoiceKey,
            invoiceNo: input.invoice.invoiceNo,
          },
          prepared.files[0]
        )
      : null;
  if (!result) {
    const form = new FormData();
    form.append('action', 'invoice_upload');
    form.append('accountId', String(input.accountId));
    form.append('invoiceKey', String(input.invoice.invoiceKey));
    form.append('invoiceNo', input.invoice.invoiceNo);
    for (const file of prepared.files) form.append('files', file, file.name);
    result = await call<Uploaded>(form);
  }
  const debug = { client: prepared.trace, server: result.debug };
  console.info('Invoice upload debug', debug);
  return {
    ...result,
    message: prepared.notes.length ? `${result.message} (${prepared.notes.join('; ')}.)` : result.message,
    debug,
  };
}

export type PortalInvoiceFileInfo = ListedDocument;

export const listPortalInvoiceFiles = (input: DocumentRef) =>
  call<{ files: PortalInvoiceFileInfo[] }>({
    action: 'invoice_files',
    accountId: input.accountId,
    invoiceKey: input.invoice.invoiceKey,
    invoiceNo: input.invoice.invoiceNo,
  });

/** Fetch one document from the portal as it is (not base64). History is written separately. */
async function requestInvoiceFile(input: DocumentRef, imageKey: number): Promise<Blob> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.functions.invoke('portal-upload', {
    body: {
      action: 'invoice_download',
      accountId: input.accountId,
      invoiceKey: input.invoice.invoiceKey,
      invoiceNo: input.invoice.invoiceNo,
      imageKey,
      skipLog: true,
    },
  });
  if (error) throw new Error((await errorMessage(error)) ?? 'The download failed.');
  if (!(data instanceof Blob)) {
    const message = (data as { error?: string } | null)?.error;
    throw new Error(message ?? 'The download failed.');
  }
  return data;
}

/** Hand a file to the browser as a download. */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function downloadPortalInvoiceFile(input: {
  accountId: number;
  invoice: PortalInvoice;
  file: PortalInvoiceFileInfo;
}): Promise<void> {
  const [file] = await fetchInvoicePackage({
    accountId: input.accountId,
    invoice: input.invoice,
    imageKeys: [input.file.image_key],
    log: true,
  });
  if (!file) throw new Error('That document is no longer on the invoice.');
  saveBlob(file.blob, file.fileName);
}

/** Record a combined-PDF download in the history as one entry. */
export const logCombinedDownload = (input: {
  accountId: number;
  invoice: DocumentRef['invoice'];
  fileNames: string[];
  /** Replaces the standard history text. */
  message?: string;
}) =>
  call<{ ok: true }>({
    action: 'invoice_download_log',
    accountId: input.accountId,
    invoiceKey: input.invoice.invoiceKey,
    invoiceNo: input.invoice.invoiceNo,
    fileNames: input.fileNames,
    message: input.message,
  });

export interface PortalBroker {
  debtorKey: number;
  name: string;
  mc: string;
  city: string;
  state: string;
  email: string;
  /** From the broker's full FactorSoft record; absent when it could not be read. */
  emails?: string[];
  creditLimit?: number;
  warning?: string;
  /** The office's broker rules, logins removed. */
  notes?: string;
  /** This client's own aging for the broker (1-15, 16-30, 31-45, 46-60, 61+ days), when asked for. */
  clientAging?: number[];
  /** This client's own no-buy reason for the broker, when asked for. */
  clientNoBuy?: string;
}

/** The invoice's customer in the portal's broker search; `candidates` is filled when there is no exact match. */
export const lookupBroker = (input: { accountId: number; invoice: PortalInvoice; /** Read the full record again, not the copy kept from today. */ fresh?: boolean }) =>
  call<{ customer: string; broker: PortalBroker | null; candidates: PortalBroker[] }>({
    action: 'broker_lookup',
    accountId: input.accountId,
    invoiceKey: input.invoice.invoiceKey,
    invoiceNo: input.invoice.invoiceNo,
    fresh: input.fresh,
  });

/** The batches a carrier had purchased on one day (YYYY-MM-DD), with the invoices of the PROCESSED ones. */
export const fetchDayBatches = async (accountId: number, date: string, skip: number[] = []) =>
  (await call<{ batches: DayBatch[] }>({ action: 'day_batches', accountId, date, skip })).batches;

export const findPortalBatch = (input: { accountId: number; batchNo: string }) =>
  call<{ batch: PortalPurchaseBatch; invoices: PortalBatchInvoiceRow[] }>({ action: 'batch_find', ...input });

export const logBatchDownload = (input: { accountId: number; batchNo: number; message: string }) =>
  call<{ ok: true }>({ action: 'batch_download_log', ...input });

function blobFromBase64(data: string): Blob {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes]);
}

export interface PortalNoa {
  doc_key: number;
  description: string;
  date: string | null;
  /** The next two come with the file relay: its link, and the file type. */
  url?: string;
  extension?: string;
}

export const listNoaDocuments = (accountId: number) =>
  call<{ documents: PortalNoa[] }>({ action: 'noa_list', accountId });

const noaFiles = new Map<string, Promise<{ fileName: string; blob: Blob }>>();

async function requestNoaFile(accountId: number, docKey: number, listed?: PortalNoa) {
  // A relay link only lasts a few minutes, so an older list is asked for again.
  const doc = listed ?? (await listNoaDocuments(accountId)).documents.find((d) => d.doc_key === docKey);
  if (!doc) throw new Error('That NOA is no longer in the portal.');
  if (!doc.url) {
    const result = await call<{ extension: string; data: string }>({ action: 'noa_file', accountId, docKey });
    return { fileName: `Notice_of_Assignment.${result.extension}`, blob: blobFromBase64(result.data) };
  }
  const extension = doc.extension ?? 'pdf';
  const blob = await fetchFromRelay(doc.url, 'the NOA');
  // An expired portal session can answer with a web page; make sure a PDF really is a PDF.
  if (extension === 'pdf' && (await blob.slice(0, 4).text()) !== '%PDF') {
    throw new Error('The portal did not send the NOA file.');
  }
  return { fileName: `Notice_of_Assignment.${extension}`, blob };
}

/**
 * The chosen Notice of Assignment as its own file. Downloaded once, then kept until the page is reloaded.
 * Pass `listed` only when the list was asked for just now.
 */
export function fetchNoaFile(
  accountId: number,
  docKey: number,
  listed?: PortalNoa
): Promise<{ fileName: string; blob: Blob }> {
  const key = `${accountId}:${docKey}`;
  let file = noaFiles.get(key);
  if (!file) {
    file = requestNoaFile(accountId, docKey, listed);
    noaFiles.set(key, file);
    // A failed download is tried again next time.
    file.catch(() => noaFiles.delete(key));
  }
  return file;
}

/** Room for a large batch, so checking it and then downloading it does not fetch it twice. */
const DOCUMENT_CACHE_BYTES = 600 * 1024 * 1024;
const RELAY_AT_ONCE = 4;

const documents = createDocumentCache(
  {
    list: async (ref) => (await listPortalInvoiceFiles(ref)).files,
    download: async (ref, wanted) => {
      const lost = wanted.find((doc) => doc.problem);
      if (lost) throw new Error(lost.problem);
      // The merged PDF is only ever listed alone.
      if (wanted[0]?.merged) {
        const doc = wanted[0];
        const blob = await fetchMergedPdf(() =>
          doc.url ? fetchFromRelay(doc.url, doc.file_name) : requestInvoiceFile(ref, doc.image_key)
        );
        return [{ fileName: doc.file_name, blob }];
      }
      // With the file relay set up, documents come from there and none pass through Supabase.
      if (wanted.some((doc) => doc.url)) {
        const files: { fileName: string; blob: Blob }[] = [];
        for (let i = 0; i < wanted.length; i += RELAY_AT_ONCE) {
          const group = wanted.slice(i, i + RELAY_AT_ONCE).map(async (doc) => {
            if (!doc.url) throw new Error(`There is no download link for ${doc.file_name}.`);
            return { fileName: doc.file_name, blob: await fetchFromRelay(doc.url, doc.file_name) };
          });
          files.push(...(await Promise.all(group)));
        }
        return files;
      }
      // A single document comes as it is, which is smaller than base64.
      if (wanted.length === 1) {
        return [{ fileName: wanted[0].file_name, blob: await requestInvoiceFile(ref, wanted[0].image_key) }];
      }
      const result = await call<{ files: { file_name: string; data: string }[] }>({
        action: 'invoice_package',
        accountId: ref.accountId,
        invoiceKey: ref.invoice.invoiceKey,
        invoiceNo: ref.invoice.invoiceNo,
        imageKeys: wanted.map((f) => f.image_key),
        log: false,
      });
      return result.files.map((f) => ({ fileName: f.file_name, blob: blobFromBase64(f.data) }));
    },
  },
  DOCUMENT_CACHE_BYTES
);

/** The invoice's document list, with the bytes of the wanted ones. Only what is not already here is downloaded. */
export const fetchInvoiceDocuments = (input: DocumentRef & DocumentQuery) =>
  documents.get({ accountId: input.accountId, invoice: input.invoice }, { want: input.want, reuse: input.reuse });

/** All requested documents of one invoice. */
export async function fetchInvoicePackage(input: {
  accountId: number;
  invoice: DocumentRef['invoice'];
  /** Leave out to get every document on the invoice. */
  imageKeys?: number[];
  /** Write a history entry for these files. */
  log?: boolean;
}): Promise<{ fileName: string; blob: Blob; merged?: boolean }[]> {
  const keys = input.imageKeys;
  const found = await fetchInvoiceDocuments({
    accountId: input.accountId,
    invoice: input.invoice,
    // The merged PDF stands in for whichever files were asked for.
    want: keys ? (doc) => Boolean(doc.merged) || keys.includes(doc.image_key) : undefined,
  });
  const files = found.flatMap((doc) =>
    doc.blob ? [{ fileName: doc.file_name, blob: doc.blob, merged: doc.merged }] : []
  );
  // Written from here so that a document already downloaded still shows in the history.
  if (input.log && files.length) {
    await logCombinedDownload({
      accountId: input.accountId,
      invoice: input.invoice,
      fileNames: files.map((f) => f.fileName),
      message: files.some((f) => f.merged)
        ? MERGED_NOTE
        : files.length === 1
          ? 'Downloaded.'
          : `Downloaded ${files.length} documents.`,
    }).catch(() => {});
  }
  return files;
}

export interface RevisedInvoice {
  id: number;
  original_invoice_no: string;
  new_invoice_no: string;
  po_no: string;
  broker: string;
  amount: number;
  created_by: string | null;
  created_at: string;
  /** False once the invoice was processed or removed in the portal itself. */
  in_portal: boolean;
  /** Names of the documents already attached to the invoice. */
  files: string[];
}

export const listRevisedInvoices = (accountId: number) =>
  call<{ revised: RevisedInvoice[] }>({ action: 'revised_list', accountId });

export const createRevisedInvoice = (input: {
  accountId: number;
  invoice: PortalInvoice;
  amount: number;
  description?: string;
}) =>
  call<{ revised: { id: number; original_invoice_no: string; new_invoice_no: string; amount: number } }>({
    action: 'revised_create',
    accountId: input.accountId,
    invoiceKey: input.invoice.invoiceKey,
    invoiceNo: input.invoice.invoiceNo,
    amount: input.amount,
    description: input.description ?? '',
  });

export const removeRevisedInvoice = (input: { accountId: number; id: number }) =>
  call<{ ok: true }>({ action: 'revised_remove', ...input });

export const processRevisedInvoices = (input: { accountId: number; ids: number[] }) =>
  call<{ processed: number; total: number; message: string }>({ action: 'revised_process', ...input });

export async function uploadRevisedDocuments(input: { accountId: number; id: number; files: File[] }) {
  const prepared = await prepareForPortal(input.files);
  if (prepared.files.length === 1) {
    const sent = await uploadThroughRelay<{ message: string }>(
      input.accountId,
      { action: 'revised_upload_prepare', id: input.id },
      prepared.files[0]
    );
    if (sent) return { uploaded: 1 };
  }
  const form = new FormData();
  form.append('action', 'revised_upload');
  form.append('accountId', String(input.accountId));
  form.append('id', String(input.id));
  for (const file of prepared.files) form.append('files', file, file.name);
  return call<{ uploaded: number }>(form);
}
