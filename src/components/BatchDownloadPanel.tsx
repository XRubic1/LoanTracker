import { useEffect, useRef, useState } from 'react';
import JSZip from 'jszip';
import { mergeIntoOnePdf } from '@/lib/mergeInvoicePdf';
import { MERGED_NOTE } from '@/lib/portalDocuments';
import {
  downloadPortalInvoiceFile,
  fetchInvoicePackage,
  findPortalBatch,
  listPortalInvoiceFiles,
  logBatchDownload,
  saveBlob,
  type PortalAccount,
  type PortalBatchInvoiceRow,
  type PortalInvoice,
  type PortalInvoiceFileInfo,
  type PortalPurchaseBatch,
} from '@/lib/portalUpload';

const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const CONCURRENCY = 3;
/** Folder size limit when splitting a batch (bytes). */
const FOLDER_LIMIT_BYTES = 90 * 1024 * 1024;

/** An invoice that ended up with nothing to download. */
interface MissingInvoice {
  invoiceKey: number;
  invoiceNo: string;
  customer: string;
  amount: number;
  reason: string;
}

/** Short list of invoice numbers for the history entry. */
function missingSummary(missing: MissingInvoice[]): string {
  if (missing.length === 0) return '';
  const shown = missing.slice(0, 5).map((m) => `#${m.invoiceNo}`);
  const more = missing.length > 5 ? ` (+${missing.length - 5} more)` : '';
  return ` No documents on ${missing.length} invoice${missing.length === 1 ? '' : 's'}: ${shown.join(', ')}${more}.`;
}

/** Which invoices came as the portal's merged PDF, because it could not send their separate files. */
function mergedSummary(invoiceNos: string[]): string {
  if (invoiceNos.length === 0) return '';
  const shown = invoiceNos.slice(0, 5).map((n) => `#${n}`);
  const more = invoiceNos.length > 5 ? ` (+${invoiceNos.length - 5} more)` : '';
  return ` Portal's merged PDF used for ${invoiceNos.length} invoice${invoiceNos.length === 1 ? '' : 's'}, whose separate files returned 404: ${shown.join(', ')}${more}.`;
}

interface PendingFile {
  /** Path inside the invoice's slot: a PDF name, or folder/file name. */
  path: string;
  data: Blob;
  size: number;
}

const safeName = (text: string) => text.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** One invoice in the batch. Opening it shows its documents, as the portal's invoice page does. */
function BatchInvoiceRow({
  accountId,
  row,
  open,
  onToggle,
  missingReason,
}: {
  accountId: number;
  row: PortalBatchInvoiceRow;
  open: boolean;
  onToggle: () => void;
  /** Set after a download when this invoice had nothing to download. */
  missingReason?: string;
}) {
  const [files, setFiles] = useState<PortalInvoiceFileInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const invoice: PortalInvoice = {
    invoiceKey: row.invoice_key,
    invoiceNo: row.invoice_no,
    debtorName: row.customer,
    poId: '',
    amount: row.amount,
    balance: 0,
    invoiceDate: null,
    batchNo: '',
  };

  useEffect(() => {
    if (!open || files) return;
    setError(null);
    listPortalInvoiceFiles({ accountId, invoice })
      .then((result) => setFiles(result.files))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load the documents'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-left text-sm hover:bg-surface"
      >
        <span className="inline-block w-2 text-muted">{open ? '▾' : '▸'}</span>
        <span className="w-20 font-semibold text-accent">#{row.invoice_no}</span>
        <span className="min-w-0 flex-1 truncate text-ink">{row.customer}</span>
        {missingReason && (
          <span className="rounded bg-red/10 px-1.5 py-0.5 text-[10px] font-medium text-red" title={missingReason}>
            No documents
          </span>
        )}
        <span className="text-xs text-muted">{money(row.amount)}</span>
      </button>
      {open && (
        <div className="space-y-1 border-t border-border bg-surface px-6 py-2">
          {!files && !error && <p className="text-xs text-muted">Loading documents…</p>}
          {error && <p className="text-xs text-red">{error}</p>}
          {files && files.length === 0 && <p className="text-xs text-muted">No documents on this invoice.</p>}
          {files?.some((file) => file.merged) && <p className="text-xs text-yellow">{MERGED_NOTE}</p>}
          {files?.map((file) => (
            <div key={file.image_key} className="flex items-center justify-between gap-3 text-xs">
              <span className="min-w-0 truncate text-ink" title={file.problem}>
                {file.file_name}
                {file.problem && <span className="ml-2 text-red">Missing in the portal</span>}
              </span>
              <button
                type="button"
                disabled={busy != null}
                onClick={() => {
                  setBusy(file.image_key);
                  downloadPortalInvoiceFile({ accountId, invoice, file })
                    .catch((err) => setError(err instanceof Error ? err.message : 'The download failed'))
                    .finally(() => setBusy(null));
                }}
                className="flex-shrink-0 text-accent hover:underline disabled:opacity-60"
              >
                {busy === file.image_key ? 'Downloading…' : 'Download'}
              </button>
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

/** Find a purchase batch, list its invoices, and download all their paperwork as one ZIP. */
export function BatchDownloadPanel({ accounts, onDownloaded }: { accounts: PortalAccount[]; onDownloaded: () => void }) {
  const cancelRef = useRef(false);
  const [accountId, setAccountId] = useState<number | ''>(accounts[0]?.id ?? '');
  const [batchNo, setBatchNo] = useState('');
  const [finding, setFinding] = useState(false);
  const [findError, setFindError] = useState<string | null>(null);
  const [batch, setBatch] = useState<{ info: PortalPurchaseBatch; invoices: PortalBatchInvoiceRow[] } | null>(null);
  const [openKey, setOpenKey] = useState<number | null>(null);
  const [combine, setCombine] = useState(true);
  const [splitFolders, setSplitFolders] = useState(false);
  const [singlePdf, setSinglePdf] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<{
    ok: boolean;
    text: string;
    details?: string[];
    missing?: MissingInvoice[];
    /** Says which invoices came as the portal's merged PDF. */
    merged?: string;
  } | null>(null);
  const [missingByKey, setMissingByKey] = useState<Map<number, string>>(new Map());

  useEffect(() => {
    if (accountId === '' && accounts[0]) setAccountId(accounts[0].id);
  }, [accounts, accountId]);

  const find = async (event: React.FormEvent) => {
    event.preventDefault();
    if (accountId === '') return;
    setFinding(true);
    setFindError(null);
    setBatch(null);
    setResult(null);
    setOpenKey(null);
    try {
      const found = await findPortalBatch({ accountId, batchNo });
      setBatch({ info: found.batch, invoices: found.invoices });
    } catch (err) {
      setFindError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setFinding(false);
    }
  };

  const downloadZip = async () => {
    if (accountId === '' || !batch) return;
    const { info, invoices } = batch;
    cancelRef.current = false;
    setResult(null);
    setMissingByKey(new Map());
    setProgress({ done: 0, total: invoices.length });

    const zip = new JSZip();
    const folder = zip.folder(`Batch_${info.batch_no}`) as JSZip;
    /** Files per invoice, kept in batch order so folders fill predictably. */
    const collected: PendingFile[][] = invoices.map(() => []);
    const problems: string[] = [];
    const missing: MissingInvoice[] = [];
    /** Which invoices (by place in the batch) came as the portal's merged PDF. */
    const fromMerged = new Set<number>();
    let documents = 0;
    let invoicesWithDocs = 0;
    let done = 0;
    let cursor = 0;

    const worker = async () => {
      while (!cancelRef.current) {
        const index = cursor;
        const row = invoices[index];
        cursor += 1;
        if (!row) return;
        try {
          const files = await fetchInvoicePackage({
            accountId,
            invoice: { invoiceKey: row.invoice_key, invoiceNo: row.invoice_no },
          });
          const label = `Invoice_${safeName(row.invoice_no)}${row.customer ? `_${safeName(row.customer)}` : ''}`;
          if (files.length === 0) {
            missing.push({ invoiceKey: row.invoice_key, invoiceNo: row.invoice_no, customer: row.customer, amount: row.amount, reason: 'no documents on the invoice' });
          } else if (combine || singlePdf) {
            const merged = await mergeIntoOnePdf(files);
            if (merged.pages > 0) {
              collected[index].push({ path: `${label}.pdf`, data: merged.blob, size: merged.blob.size });
              documents += files.length - merged.skipped.length;
              invoicesWithDocs += 1;
            } else {
              missing.push({ invoiceKey: row.invoice_key, invoiceNo: row.invoice_no, customer: row.customer, amount: row.amount, reason: 'its documents are not PDFs or images that can be combined' });
            }
            for (const name of merged.skipped) problems.push(`Invoice ${row.invoice_no}: left out ${name}`);
          } else {
            for (const f of files) {
              collected[index].push({ path: `${label}/${f.fileName}`, data: f.blob, size: f.blob.size });
            }
            documents += files.length;
            invoicesWithDocs += 1;
          }
          if (collected[index].length && files.some((f) => f.merged)) fromMerged.add(index);
        } catch (err) {
          missing.push({ invoiceKey: row.invoice_key, invoiceNo: row.invoice_no, customer: row.customer, amount: row.amount, reason: err instanceof Error ? err.message : 'the download failed' });
        }
        done += 1;
        setProgress({ done, total: invoices.length });
      }
    };

    try {
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      if (cancelRef.current) {
        setResult({ ok: false, text: 'Cancelled. Nothing was downloaded.' });
        return;
      }
      if (invoicesWithDocs === 0) {
        setMissingByKey(new Map(missing.map((m) => [m.invoiceKey, m.reason])));
        setResult({ ok: false, text: 'No documents were found in this batch.', details: problems, missing });
        return;
      }
      const exportedAmount = invoices.reduce((sum, row, i) => (collected[i].length ? sum + row.amount : sum), 0);
      const batchAmount = invoices.reduce((sum, row) => sum + row.amount, 0);
      const amountNote =
        exportedAmount === batchAmount ? money(exportedAmount) : `${money(exportedAmount)} of ${money(batchAmount)}`;
      setMissingByKey(new Map(missing.map((m) => [m.invoiceKey, m.reason])));
      const noteProblems = problems.length ? ` ${problems.length} item${problems.length === 1 ? '' : 's'} not included.` : '';
      const merged = mergedSummary(invoices.filter((_, i) => fromMerged.has(i)).map((row) => row.invoice_no));

      // One PDF for the whole batch: every invoice's pages, in batch order.
      if (singlePdf) {
        const invoicePdfs = collected.flatMap((files, index) =>
          files.map((file) => ({ fileName: file.path, blob: file.data as Blob, invoiceNo: invoices[index].invoice_no }))
        );

        // Build one PDF, or (when asked) several that each stay under the limit. Invoices are never cut in half.
        const buildParts = async (group: typeof invoicePdfs): Promise<{ blob: Blob; pages: number }[]> => {
          const merged = await mergeIntoOnePdf(group.map(({ fileName, blob }) => ({ fileName, blob })));
          if (!splitFolders || merged.blob.size <= FOLDER_LIMIT_BYTES || group.length < 2) {
            if (splitFolders && merged.blob.size > FOLDER_LIMIT_BYTES) {
              problems.push(`Invoice ${group[0].invoiceNo}: its documents alone are over 90 MB, so it is a part by itself`);
            }
            return [{ blob: merged.blob, pages: merged.pages }];
          }
          const middle = Math.ceil(group.length / 2);
          return [...(await buildParts(group.slice(0, middle))), ...(await buildParts(group.slice(middle)))];
        };
        const parts = await buildParts(invoicePdfs);
        const pages = parts.reduce((n, part) => n + part.pages, 0);

        const detail = `${invoicesWithDocs} of ${invoices.length} invoices, ${amountNote} (${documents} documents, ${pages} pages)`;
        let text: string;
        if (parts.length === 1) {
          saveBlob(parts[0].blob, `Batch_${info.batch_no}.pdf`);
          text = `Exported ${detail} as one PDF, Batch_${info.batch_no}.pdf.`;
        } else {
          const bundle = new JSZip();
          parts.forEach((part, i) => {
            const name = `Batch_${info.batch_no}_part_${String(i + 1).padStart(2, '0')}_of_${String(parts.length).padStart(2, '0')}.pdf`;
            bundle.file(name, part.blob);
          });
          saveBlob(await bundle.generateAsync({ type: 'blob', compression: 'STORE' }), `Batch_${info.batch_no}.zip`);
          text = `Exported ${detail} as ${parts.length} PDFs of up to 90 MB each, in Batch_${info.batch_no}.zip.`;
        }
        setResult({ ok: true, text, details: problems, missing, merged });
        const leftOut = problems.length ? ` ${problems.length} item${problems.length === 1 ? '' : 's'} not included.` : '';
        await logBatchDownload({
          accountId,
          batchNo: info.batch_no,
          message: `${text}${merged}${leftOut}${missingSummary(missing)}`,
        }).catch(() => {});
        return;
      }

      // Keep each invoice's paperwork together; start a new folder when the next invoice would pass the limit.
      let part = 1;
      let partSize = 0;
      let parts = 1;
      collected.forEach((files, index) => {
        if (files.length === 0) return;
        const invoiceSize = files.reduce((n, file) => n + file.size, 0);
        if (splitFolders && partSize > 0 && partSize + invoiceSize > FOLDER_LIMIT_BYTES) {
          part += 1;
          partSize = 0;
        }
        partSize += invoiceSize;
        parts = Math.max(parts, part);
        const target = splitFolders ? (folder.folder(`Part_${String(part).padStart(2, '0')}`) as JSZip) : folder;
        for (const file of files) target.file(file.path, file.data);
        if (splitFolders && invoiceSize > FOLDER_LIMIT_BYTES) {
          problems.push(`Invoice ${invoices[index].invoice_no}: its documents alone are over 90 MB, so it has a folder to itself`);
        }
      });
      if (problems.length || missing.length || merged) {
        const lines = [`Batch ${info.batch_no}`];
        if (merged) lines.push('', merged.trim());
        if (missing.length) {
          lines.push('', `Invoices with no documents (${missing.length}):`);
          for (const m of missing) lines.push(`- #${m.invoiceNo} ${m.customer} ${money(m.amount)}: ${m.reason}`);
        }
        if (problems.length) lines.push('', 'Other items not included:', ...problems.map((p) => `- ${p}`));
        folder.file('_report.txt', `${lines.join('\n')}\n`);
      }
      const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
      saveBlob(blob, `Batch_${info.batch_no}.zip`);
      const text =
        `Exported ${invoicesWithDocs} of ${invoices.length} invoices, ${amountNote} (${documents} documents) as Batch_${info.batch_no}.zip` +
        `${splitFolders ? `, split into ${parts} folder${parts === 1 ? '' : 's'} of up to 90 MB` : ''}.`;
      setResult({ ok: true, text, details: problems, missing, merged });
      await logBatchDownload({
        accountId,
        batchNo: info.batch_no,
        message: `${text}${merged}${noteProblems}${missingSummary(missing)}`,
      }).catch(() => {});
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error ? err.message : 'The download failed' });
    } finally {
      setProgress(null);
      onDownloaded();
    }
  };

  if (accounts.length === 0) {
    return (
      <div className="px-4 py-8 text-center text-[12px] text-muted">
        No client has a portal login yet. Set one up on the Clients tab.
      </div>
    );
  }

  const running = progress != null;

  return (
    <div className="space-y-4 px-4 py-4">
      <form onSubmit={(e) => void find(e)} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className={labelClass}>Client</label>
            <select
              value={accountId}
              onChange={(e) => {
                setAccountId(Number(e.target.value));
                setBatch(null);
              }}
              disabled={running}
              className={inputClass}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass}>Batch #</label>
            <input
              value={batchNo}
              onChange={(e) => setBatchNo(e.target.value)}
              placeholder="130469"
              disabled={running}
              className={inputClass}
            />
          </div>
        </div>
        <button
          type="submit"
          disabled={finding || running || !batchNo.trim()}
          className="rounded-lg btn-primary px-4 py-2 text-sm disabled:opacity-60"
        >
          {finding ? 'Searching…' : 'Find batch'}
        </button>
      </form>

      {findError && <p className="text-sm text-red">{findError}</p>}

      {batch && (
        <div className="space-y-3">
          <p className="text-sm font-medium text-green">
            Batch found: {batch.invoices.length} invoice{batch.invoices.length === 1 ? '' : 's'}
            <span className="font-normal text-muted">
              {' '}
              · {batch.info.post_date ?? ''} · check {money(batch.info.check_amount)} · {batch.info.status}
            </span>
          </p>

          <ul className="max-h-[360px] divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {batch.invoices.map((row) => (
              <BatchInvoiceRow
                key={row.invoice_key}
                accountId={accountId as number}
                row={row}
                open={openKey === row.invoice_key}
                onToggle={() => setOpenKey((current) => (current === row.invoice_key ? null : row.invoice_key))}
                missingReason={missingByKey.get(row.invoice_key)}
              />
            ))}
          </ul>

          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={combine || singlePdf}
              onChange={(e) => setCombine(e.target.checked)}
              disabled={running || singlePdf}
              className="mt-1"
            />
            <span>
              Combine each invoice's documents into one PDF
              <span className="block text-[11px] text-muted">
                Off: each invoice gets its own folder with the original files.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={singlePdf}
              onChange={(e) => setSinglePdf(e.target.checked)}
              disabled={running}
              className="mt-1"
            />
            <span>
              Combine the whole batch into one PDF
              <span className="block text-[11px] text-muted">
                One file, Batch_{batch.info.batch_no}.pdf, with every invoice in order instead of a ZIP. Very large
                batches can take a while to build. Tick the option below to split it if it passes 90 MB.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={splitFolders}
              onChange={(e) => setSplitFolders(e.target.checked)}
              disabled={running}
              className="mt-1"
            />
            <span>
              {singlePdf ? 'Split into several PDFs if over 90 MB' : 'Split into folders of up to 90 MB'}
              <span className="block text-[11px] text-muted">
                {singlePdf
                  ? 'If the combined PDF is bigger than 90 MB it is cut into parts of up to 90 MB, delivered together in one ZIP. An invoice is never split between parts.'
                  : "Creates Part_01, Part_02 and so on inside the ZIP. An invoice's paperwork is never split across folders."}
              </span>
            </span>
          </label>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={running || batch.invoices.length === 0}
              onClick={() => void downloadZip()}
              className="rounded-lg btn-primary px-4 py-2 text-sm disabled:opacity-60"
            >
              {running ? 'Downloading…' : singlePdf ? `Download batch ${batch.info.batch_no} as one PDF` : `Download batch ${batch.info.batch_no} as ZIP`}
            </button>
            {running && (
              <button
                type="button"
                onClick={() => {
                  cancelRef.current = true;
                }}
                className="text-xs text-muted2 underline hover:text-ink"
              >
                Cancel
              </button>
            )}
          </div>

          {progress && (
            <div className="space-y-1">
              <div className="h-2 overflow-hidden rounded-full bg-border">
                <div
                  className="h-full rounded-full bg-accent transition-all"
                  style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }}
                />
              </div>
              <p className="text-xs text-muted">
                Invoice {progress.done} of {progress.total}
              </p>
            </div>
          )}

          {result?.missing && result.missing.length > 0 && (
            <div className="space-y-1.5 rounded-lg border border-red/40 bg-red/5 px-3 py-2" role="alert">
              <p className="text-sm font-medium text-red">
                ⚠ {result.missing.length} invoice{result.missing.length === 1 ? ' is' : 's are'} missing documents
              </p>
              <ul className="max-h-[200px] space-y-0.5 overflow-y-auto text-xs text-ink">
                {result.missing.map((m) => (
                  <li key={m.invoiceKey} className="flex flex-wrap gap-x-3">
                    <span className="w-20 font-semibold">#{m.invoiceNo}</span>
                    <span className="min-w-0 flex-1 truncate">{m.customer}</span>
                    <span className="text-muted">{money(m.amount)}</span>
                    <span className="w-full pl-[5.5rem] text-[11px] text-muted">{m.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {result && (
            <div className="space-y-1">
              <p className={`text-sm ${result.ok ? 'text-green' : 'text-red'}`}>{result.text}</p>
              {result.merged && <p className="text-sm text-yellow">{result.merged}</p>}
              {result.details && result.details.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
                  {result.details.slice(0, 20).map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                  {result.details.length > 20 && <li>…and {result.details.length - 20} more (see _report.txt in the ZIP)</li>}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
