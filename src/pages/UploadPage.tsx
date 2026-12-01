import { useCallback, useEffect, useRef, useState } from 'react';
import { Section } from '@/components/Section';
import { Badge } from '@/components/Badge';
import { RevisedInvoicePanel } from '@/components/RevisedInvoicePanel';
import { fmtDateTime } from '@/lib/utils';
import {
  fetchPortalUploads,
  checkInvoiceUploaded,
  searchPortalInvoices,
  uploadInvoiceFiles,
  type PortalAccount,
  type PortalInvoice,
  type PortalUploadLogEntry,
  type PortalUploadOverview,
} from '@/lib/portalUpload';

const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';

function formatSize(bytes: number): string {
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

const money = (value: number) =>
  value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Find one invoice by customer and invoice number, then add documents to it. */
function InvoiceUploadPanel({ accounts, onUploaded }: { accounts: PortalAccount[]; onUploaded: () => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [accountId, setAccountId] = useState<number | ''>(accounts[0]?.id ?? '');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [customer, setCustomer] = useState('');
  const [poId, setPoId] = useState('');
  const [searching, setSearching] = useState(false);
  const [matches, setMatches] = useState<PortalInvoice[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selected, setSelected] = useState<PortalInvoice | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [debug, setDebug] = useState<string | null>(null);
  /** Whether this invoice was already uploaded to from OpsDesk (undefined while checking). */
  const [uploadedBefore, setUploadedBefore] = useState<{ at: string | null; by: string | null } | null | undefined>(undefined);
  const [docsCheckFailed, setDocsCheckFailed] = useState(false);
  /** Set when the user tries to add documents to an invoice that is already locked. */
  const [blockedAttempt, setBlockedAttempt] = useState(false);

  useEffect(() => {
    setUploadedBefore(undefined);
    setDocsCheckFailed(false);
    setBlockedAttempt(false);
    setResult(null);
    setDebug(null);
    if (!selected || accountId === '') return;
    let cancelled = false;
    checkInvoiceUploaded({ accountId, invoice: selected })
      .then((res) => {
        if (!cancelled) setUploadedBefore(res.uploaded ? { at: res.at, by: res.by } : null);
      })
      .catch(() => {
        // The server checks again before uploading, so a failed look-up here only hides the early warning.
        if (!cancelled) {
          setDocsCheckFailed(true);
          setUploadedBefore(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selected, accountId]);
  const locked = Boolean(uploadedBefore);

  useEffect(() => {
    if (accountId === '' && accounts[0]) setAccountId(accounts[0].id);
  }, [accounts, accountId]);

  const account = accounts.find((a) => a.id === accountId);

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    if (accountId === '') return;
    setSearching(true);
    setSearchError(null);
    setResult(null);
    setSelected(null);
    try {
      const { invoices } = await searchPortalInvoices({
        accountId,
        invoice: invoiceNo,
        debtorName: customer,
        poId,
      });
      setMatches(invoices);
      if (invoices.length === 1) setSelected(invoices[0]);
    } catch (err) {
      setMatches(null);
      setSearchError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setSearching(false);
    }
  };

  const addFiles = (list: FileList | File[]) => {
    if (locked) {
      setBlockedAttempt(true);
      return;
    }
    // Copy now: the input's FileList is live and is emptied right after this call, while React may run
    // the state update later.
    const picked = Array.from(list);
    setFiles((current) => {
      const known = new Set(current.map((f) => `${f.name}:${f.size}`));
      return [...current, ...picked.filter((f) => !known.has(`${f.name}:${f.size}`))];
    });
  };

  const upload = async () => {
    if (accountId === '' || !selected || locked || files.length === 0) return;
    const question =
      `Upload ${files.length} file${files.length === 1 ? '' : 's'} to invoice ${selected.invoiceNo} (${selected.debtorName}) for ${account?.label}?

` +
      'You will not be able to add more files to this invoice from OpsDesk afterwards. Is all the paperwork added?';
    if (!window.confirm(question)) return;
    setBusy(true);
    setResult(null);
    setDebug(null);
    try {
      const done = await uploadInvoiceFiles({ accountId, invoice: selected, files });
      setDebug(JSON.stringify(done.debug, null, 2));
      setResult({ ok: true, text: done.message });
      setFiles([]);
      // Lock straight away; the success message stays on screen next to the warning.
      setUploadedBefore({ at: new Date().toISOString(), by: null });
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error ? err.message : 'Upload failed' });
    } finally {
      setBusy(false);
      onUploaded();
    }
  };

  if (accounts.length === 0) {
    return <div className="px-4 py-8 text-center text-[12px] text-muted">No client has a portal login yet. Set one up on the Clients tab.</div>;
  }

  const hasQuery = Boolean(invoiceNo.trim() || customer.trim() || poId.trim());

  return (
    <div className="space-y-4 px-4 py-4">
      <form onSubmit={(e) => void search(e)} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-4">
          <div>
            <label className={labelClass}>Client</label>
            <select
              value={accountId}
              onChange={(e) => {
                setAccountId(Number(e.target.value));
                setMatches(null);
                setSelected(null);
              }}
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
            <label className={labelClass}>Invoice #</label>
            <input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} placeholder="33473" className={inputClass} />
          </div>
          <div>
            <label className={labelClass}>Customer (broker)</label>
            <input value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="C.H. Robinson" className={inputClass} />
          </div>
          <div>
            <label className={labelClass}>PO / load #</label>
            <input value={poId} onChange={(e) => setPoId(e.target.value)} className={inputClass} />
          </div>
        </div>
        <button
          type="submit"
          disabled={searching || !hasQuery}
          className="rounded-lg btn-primary px-4 py-2 text-sm disabled:opacity-60"
        >
          {searching ? 'Searching…' : 'Find invoice'}
        </button>
      </form>

      {searchError && <p className="text-sm text-red">{searchError}</p>}

      {matches && (
        <div className="space-y-2">
          <p className={`text-sm font-medium ${matches.length === 0 ? 'text-red' : 'text-green'}`}>
            {matches.length === 0
              ? 'No invoice found. Check the invoice number and customer, then search again.'
              : matches.length === 1
                ? 'Invoice found.'
                : `${matches.length} invoices found. Pick the right one.`}
          </p>
          {matches.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {matches.map((m) => (
                <li key={m.invoiceKey}>
                  <button
                    type="button"
                    onClick={() => setSelected(m)}
                    className={`flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-left text-sm ${
                      selected?.invoiceKey === m.invoiceKey ? 'bg-accent/10' : 'hover:bg-surface'
                    }`}
                  >
                    <span className="w-20 font-semibold text-ink">#{m.invoiceNo}</span>
                    <span className="min-w-0 flex-1 truncate text-ink">{m.debtorName}</span>
                    <span className="text-xs text-muted">PO {m.poId || '—'}</span>
                    <span className="text-xs text-muted">{m.invoiceDate ?? ''}</span>
                    <span className="text-xs text-muted">
                      {money(m.amount)} · balance {money(m.balance)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {selected && locked && (
        <p className="rounded-lg border border-red/40 bg-red/10 px-3 py-3 text-sm text-red">
          Invoice #{selected.invoiceNo} was already uploaded from OpsDesk
          {uploadedBefore?.at ? ` on ${fmtDateTime(uploadedBefore.at)}` : ''}
          {uploadedBefore?.by ? ` by ${uploadedBefore.by}` : ''}. Uploading again is blocked. Upload more paperwork from Cadence.
        </p>
      )}

      {selected && (
        <>
          {!locked && (
            <p className="rounded-lg border border-border bg-surface px-3 py-2 text-xs text-muted">
              Add all the paperwork for this invoice now. After this upload you can't add more to it from OpsDesk. Multiple files are combined into one PDF.
            </p>
          )}
          {docsCheckFailed && (
            <p className="text-xs text-muted">Could not check earlier uploads for this invoice; the upload will check again.</p>
          )}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              addFiles(e.dataTransfer.files);
            }}
            onClick={() => (locked ? setBlockedAttempt(true) : fileInput.current?.click())}
            aria-disabled={locked}
            className={`rounded-lg border-2 border-dashed px-4 py-6 text-center text-sm ${
              locked
                ? `cursor-not-allowed text-muted opacity-60 ${blockedAttempt ? 'border-red' : 'border-border'}`
                : `cursor-pointer ${
                    dragging ? 'border-accent bg-accent/5 text-ink' : 'border-border text-muted hover:border-accent'
                  }`
            }`}
          >
            {locked
              ? `No more documents can be added to invoice #${selected.invoiceNo}.`
              : `Drop documents for invoice #${selected.invoiceNo} here, or click to choose (several files are combined into one PDF; big ones are compressed)`}
            <input
              ref={fileInput}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </div>

          {locked && blockedAttempt && (
            <p className="text-sm text-red" role="alert">
              Upload blocked: invoice #{selected.invoiceNo} already has its documents. Upload more paperwork from Cadence.
            </p>
          )}

          {files.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {files.map((file) => (
                <li key={`${file.name}:${file.size}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0 truncate text-ink">{file.name}</span>
                  <span className="flex flex-shrink-0 items-center gap-3 text-xs text-muted">
                    {formatSize(file.size)}
                    <button type="button" onClick={() => setFiles((c) => c.filter((f) => f !== file))} className="hover:text-red">
                      Remove
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={busy || locked || uploadedBefore === undefined || files.length === 0 || files.some((f) => f.size > 50 * 1024 * 1024)}
              onClick={() => void upload()}
              className="rounded-lg btn-primary px-4 py-2 text-sm disabled:opacity-60"
            >
              {busy ? 'Uploading…' : `Upload to invoice #${selected.invoiceNo}`}
            </button>
            {result && <span className={`text-sm ${result.ok ? 'text-green' : 'text-red'}`}>{result.text}</span>}
          </div>
          {debug && (
            <details className="text-xs text-muted">
              <summary className="cursor-pointer">Debug details</summary>
              <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded-lg border border-border p-3">{debug}</pre>
            </details>
          )}
        </>
      )}
    </div>
  );
}

/** Past uploads, folded away until opened. Each shows who uploaded it. */
export function RecentUploads({
  entries,
  title = 'Recent uploads',
}: {
  entries: PortalUploadLogEntry[];
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="panel-surface">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-4 py-[11px] text-left"
      >
        <span className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.04em] text-ink">
          <span className="inline-block w-2">{open ? '▾' : '▸'}</span>
          {title}
          <span className="count-badge">{entries.length}</span>
        </span>
      </button>
      {open && (
        <div className="border-t border-border">
          {entries.length === 0 ? (
            <div className="px-4 py-6 text-center text-[12px] text-muted">Nothing uploaded yet.</div>
          ) : (
            entries.map((entry) => (
              <div key={entry.id} className="flex flex-wrap items-start gap-3 border-b border-border px-4 py-3 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-ink">
                    {entry.account_label}
                    {entry.batch_no ? (
                      <span className="font-normal text-muted">
                        {' '}
                        · {/^\d+$/.test(entry.batch_no) ? `Batch ${entry.batch_no}` : entry.batch_no.replace(/^(Download|Revised) · /, '')}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 truncate text-xs text-muted" title={entry.file_names.join(', ')}>
                    {entry.file_names.join(', ')}
                  </div>
                  {entry.message && <div className="mt-0.5 text-xs text-muted">{entry.message}</div>}
                </div>
                <div className="flex flex-col items-end gap-1 text-xs text-muted">
                  <div className="flex gap-1.5">
                    {entry.processed && <Badge variant="ok">Processed</Badge>}
                    <Badge variant={entry.status === 'success' ? 'ok' : entry.status === 'pending' ? 'due' : 'overdue'}>
                      {entry.status === 'success'
                        ? entry.batch_no?.startsWith('Download')
                          ? 'Downloaded'
                          : 'Uploaded'
                        : entry.status === 'pending'
                          ? 'Unconfirmed'
                          : 'Failed'}
                    </Badge>
                  </div>
                  <span className="text-ink">By {entry.uploaded_by || 'unknown'}</span>
                  <span>{fmtDateTime(entry.created_at)}</span>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}

export function UploadPage() {
  const [tab, setTab] = useState<'revised' | 'invoice'>('invoice');
  const [overview, setOverview] = useState<PortalUploadOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setOverview(await fetchPortalUploads());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load uploads');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const accounts = overview?.accounts ?? [];
  const log = overview?.log ?? [];

  return (
    <div className="space-y-4">
      <div className="page-header">
        <h1 className="page-title">Upload</h1>
      </div>
      <p className="text-sm text-muted2">
        Upload documents to a client's TruFunding portal. Set each client's portal login on the Clients tab.
      </p>
      {error && <p className="rounded-lg border border-red/30 bg-tag-overdue px-3 py-2 text-sm text-tag-overdue-fg">{error}</p>}

      <div className="flex gap-1 border-b border-border" role="tablist">
        {(
          [
            ['invoice', 'Invoice documents'],
            ['revised', 'Revised invoices'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
              tab === id ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'revised' ? (
        <>
          <Section title="Revised invoices" noPadding>
            <RevisedInvoicePanel accounts={accounts} onChanged={() => void load()} />
          </Section>
          <RecentUploads entries={log.filter((e) => e.batch_no?.startsWith('Revised'))} title="Recent activity" />
        </>
      ) : (
        <>
          <Section title="Upload to an invoice" noPadding>
            <InvoiceUploadPanel accounts={accounts} onUploaded={() => void load()} />
          </Section>
          <RecentUploads entries={log.filter((e) => !/^\d+$/.test(e.batch_no ?? '') && !e.batch_no?.startsWith('Download') && !e.batch_no?.startsWith('Revised'))} />
        </>
      )}
    </div>
  );
}
