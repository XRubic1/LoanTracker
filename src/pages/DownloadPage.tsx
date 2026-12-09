import { useCallback, useEffect, useState } from 'react';
import { Section } from '@/components/Section';
import { BatchDownloadPanel } from '@/components/BatchDownloadPanel';
import { NoaDownloadPanel } from '@/components/NoaDownloadPanel';
import { InvoiceGeneratePanel } from '@/components/InvoiceGeneratePanel';
import { BrokerEmailPanel } from '@/components/BrokerEmailPanel';
import { StampModal } from '@/components/StampModal';
import { loadStampPlacement, saveStampPlacement, type StampPlacement } from '@/lib/stamp';
import { RecentUploads } from '@/pages/UploadPage';
import { BatchSendPanel } from '@/components/BatchSendPanel';
import { buildPaperworkPacket, fetchNewestNoa } from '@/lib/packet';
import { MERGED_NOTE } from '@/lib/portalDocuments';
import {
  fetchInvoicePackage,
  logCombinedDownload,
  saveBlob,
  fetchPortalUploads,
  listPortalInvoiceFiles,
  searchPortalInvoices,
  type PortalAccount,
  type PortalInvoice,
  type PortalInvoiceFileInfo,
  type PortalUploadOverview,
} from '@/lib/portalUpload';

const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';

const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Find one invoice, see its documents, and download them. */
function InvoiceDownloadPanel({ accounts, onDownloaded }: { accounts: PortalAccount[]; onDownloaded: () => void }) {
  const [accountId, setAccountId] = useState<number | ''>(accounts[0]?.id ?? '');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [customer, setCustomer] = useState('');
  const [poId, setPoId] = useState('');
  const [searching, setSearching] = useState(false);
  const [matches, setMatches] = useState<PortalInvoice[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selected, setSelected] = useState<PortalInvoice | null>(null);
  const [files, setFiles] = useState<PortalInvoiceFileInfo[] | null>(null);
  const [docsOpen, setDocsOpen] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [downloading, setDownloading] = useState<number | 'all' | 'merged' | 'email' | null>(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [mergeNote, setMergeNote] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  /** Set when the last download used the portal's merged PDF. */
  const [portalNote, setPortalNote] = useState<string | null>(null);
  /** Also put the client's newest Notice of Assignment at the end of the combined PDF. */
  const [includeNoa, setIncludeNoa] = useState(false);
  /** The confirmed stamp for page one of one invoice's combined PDF (download and email). */
  const [confirmedStamp, setConfirmedStamp] = useState<{ invoice: string; placement: StampPlacement } | null>(null);
  const [stampOpen, setStampOpen] = useState(false);
  const stampKey = selected ? `${accountId}:${selected.invoiceKey}` : '';
  const stampPlacement = confirmedStamp?.invoice === stampKey ? confirmedStamp.placement : null;

  useEffect(() => {
    if (accountId === '' && accounts[0]) setAccountId(accounts[0].id);
  }, [accounts, accountId]);

  const loadFiles = useCallback(async (account: number, invoice: PortalInvoice) => {
    setLoadingFiles(true);
    setFiles(null);
    setFilesError(null);
    setDownloadError(null);
    setMergeNote(null);
    try {
      setFiles((await listPortalInvoiceFiles({ accountId: account, invoice })).files);
    } catch (err) {
      setFilesError(err instanceof Error ? err.message : 'Could not load the documents');
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  const select = (invoice: PortalInvoice) => {
    setConfirmedStamp(null);
    setStampOpen(false);
    setSelected(invoice);
    setFiles(null);
    setFilesError(null);
    setDocsOpen(false);
    setDownloadError(null);
    setMergeNote(null);
    setPortalNote(null);
  };

  /** The document list is only fetched when the person opens it. */
  const toggleDocs = () => {
    const next = !docsOpen;
    setDocsOpen(next);
    if (next && !files && accountId !== '' && selected) void loadFiles(accountId, selected);
  };

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    if (accountId === '') return;
    setSearching(true);
    setSearchError(null);
    setSelected(null);
    setFiles(null);
    setDocsOpen(false);
    try {
      const { invoices } = await searchPortalInvoices({ accountId, invoice: invoiceNo, debtorName: customer, poId });
      setMatches(invoices);
      if (invoices.length === 1) select(invoices[0]);
    } catch (err) {
      setMatches(null);
      setSearchError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setSearching(false);
    }
  };

  /**
   * Every document of the invoice (and the NOA when ticked) as a single PDF, for download or email,
   * stamped on page one when asked. The stamp preview asks for it unstamped.
   */
  const buildPacket = async (placement = stampPlacement) => {
    if (accountId === '' || !selected) throw new Error('Find the invoice first.');
    const documents = await fetchInvoicePackage({ accountId, invoice: selected });
    return buildPaperworkPacket({
      invoiceNo: selected.invoiceNo,
      customer: selected.debtorName,
      documents,
      noa: includeNoa && documents.length > 0 ? await fetchNewestNoa(accountId) : null,
      stamp: placement,
    });
  };

  const downloadMerged = async () => {
    if (accountId === '' || !selected) return;
    setDownloading('merged');
    setDownloadError(null);
    setMergeNote(null);
    setPortalNote(null);
    try {
      const packet = await buildPacket();
      await logCombinedDownload({
        accountId,
        invoice: selected,
        fileNames: packet.sourceNames,
        message: packet.portalMerged ? MERGED_NOTE : undefined,
      }).catch(() => {});
      saveBlob(packet.blob, packet.fileName);
      if (packet.portalMerged) setPortalNote(MERGED_NOTE);
      setMergeNote(
        // The portal's merged PDF holds every document in one file, so a count of files would mislead.
        (packet.portalMerged
          ? `Saved ${packet.fileName}${packet.includesNoa ? ' with the NOA' : ''} (${packet.pages} page${packet.pages === 1 ? '' : 's'}).`
          : `Combined ${packet.added} document${packet.added === 1 ? '' : 's'}${packet.includesNoa ? ' and the NOA' : ''} into one PDF (${packet.pages} page${packet.pages === 1 ? '' : 's'}).`) +
          (packet.stamped ? ' Page 1 is stamped.' : '') +
          (packet.skipped.length ? ` Could not add: ${packet.skipped.join(', ')}.` : '')
      );
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'The download failed');
    } finally {
      setDownloading(null);
      onDownloaded();
    }
  };

  const download = async (which: PortalInvoiceFileInfo[], marker: number | 'all') => {
    if (accountId === '' || !selected) return;
    setDownloading(marker);
    setDownloadError(null);
    setPortalNote(null);
    try {
      const received = await fetchInvoicePackage({
        accountId,
        invoice: selected,
        imageKeys: which.map((f) => f.image_key),
        log: true,
      });
      for (const file of received) saveBlob(file.blob, file.fileName);
      if (received.some((file) => file.merged)) setPortalNote(MERGED_NOTE);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'The download failed');
    } finally {
      setDownloading(null);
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
                setFiles(null);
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
              ? 'No invoice found. Check the invoice number, load number and customer, then search again.'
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
                    onClick={() => select(m)}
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

      {selected && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              disabled={downloading != null}
              onClick={() => void downloadMerged()}
              className="rounded-lg btn-primary px-5 py-2 text-sm disabled:opacity-60"
            >
              {downloading === 'merged' ? 'Preparing PDF…' : `Download invoice #${selected.invoiceNo} as one PDF`}
            </button>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={includeNoa}
                disabled={downloading != null}
                onChange={(e) => setIncludeNoa(e.target.checked)}
              />
              Include NOA
            </label>
            <button
              type="button"
              onClick={() => setStampOpen(true)}
              disabled={downloading != null}
              className="rounded-lg border border-border px-4 py-2 text-sm text-accent hover:border-accent disabled:opacity-60"
            >
              {stampPlacement ? 'Edit stamp' : 'Stamp invoice'}
            </button>
            {stampPlacement && (
              <span className="flex items-center gap-2 text-xs text-green">
                ✓ Stamp on page 1
                <button
                  type="button"
                  onClick={() => setConfirmedStamp(null)}
                  disabled={downloading != null}
                  className="text-muted underline hover:text-red disabled:opacity-60"
                >
                  Remove
                </button>
              </span>
            )}
            <button
              type="button"
              onClick={() => setEmailOpen((v) => !v)}
              disabled={downloading != null}
              aria-expanded={emailOpen}
              className="rounded-lg border border-border px-4 py-2 text-sm text-accent hover:border-accent disabled:opacity-60"
            >
              Email to broker
            </button>
            <button
              type="button"
              onClick={toggleDocs}
              aria-expanded={docsOpen}
              className="text-xs text-muted2 hover:text-ink"
            >
              <span className="mr-1 inline-block w-2">{docsOpen ? '▾' : '▸'}</span>
              Individual documents{files ? ` (${files.length})` : ''}
            </button>
          </div>

          {stampOpen && (
            <StampModal
              key={stampKey}
              title={`Stamp invoice #${selected.invoiceNo}`}
              // Starts where this invoice's stamp is, or where the last one was left.
              initialPlacement={stampPlacement ?? loadStampPlacement()}
              loadPacket={async () => (await buildPacket(null)).blob}
              onConfirm={(placement) => {
                saveStampPlacement(placement);
                setConfirmedStamp({ invoice: stampKey, placement });
                setStampOpen(false);
              }}
              onCancel={() => setStampOpen(false)}
            />
          )}

          {emailOpen && accountId !== '' && (
            <BrokerEmailPanel
              key={`${accountId}:${selected.invoiceKey}`}
              accountId={accountId}
              invoice={selected}
              includeNoa={includeNoa}
              busy={downloading != null}
              onBusy={(busy) => setDownloading(busy ? 'email' : null)}
              buildPacket={buildPacket}
              onDone={onDownloaded}
            />
          )}

          {docsOpen && (
            <div className="space-y-2">
              {loadingFiles && <p className="text-sm text-muted">Loading…</p>}
              {filesError && <p className="text-sm text-red">{filesError}</p>}
              {files && files.length === 0 && <p className="text-sm text-muted">No documents attached.</p>}
              {files?.some((file) => file.merged) && <p className="text-sm text-yellow">{MERGED_NOTE}</p>}
              {files && files.length > 0 && (
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {files.map((file) => (
                    <li key={file.image_key} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                      <span className="min-w-0 truncate text-ink" title={file.problem}>
                        {file.file_name}
                        {file.problem && <span className="ml-2 text-xs text-red">Missing in the portal</span>}
                      </span>
                      <button
                        type="button"
                        disabled={downloading != null}
                        onClick={() => void download([file], file.image_key)}
                        className="flex-shrink-0 rounded-lg border border-border px-3 py-1 text-xs text-accent hover:border-accent disabled:opacity-60"
                      >
                        {downloading === file.image_key ? 'Downloading…' : 'Download'}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {files && files.length > 1 && (
                <button
                  type="button"
                  disabled={downloading != null}
                  onClick={() => void download(files, 'all')}
                  className="text-xs text-muted2 underline hover:text-ink disabled:opacity-60"
                >
                  {downloading === 'all' ? 'Downloading…' : `Download all ${files.length} separately`}
                </button>
              )}
            </div>
          )}
          {portalNote && <p className="text-sm text-yellow">{portalNote}</p>}
          {mergeNote && <p className="text-sm text-green">{mergeNote}</p>}
          {downloadError && <p className="text-sm text-red">{downloadError}</p>}
        </div>
      )}
    </div>
  );
}

export function DownloadPage() {
  const [overview, setOverview] = useState<PortalUploadOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'invoice' | 'make' | 'batch' | 'send' | 'noa'>('invoice');

  const load = useCallback(async () => {
    try {
      setOverview(await fetchPortalUploads());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const accounts = overview?.accounts ?? [];
  const downloads = (overview?.log ?? []).filter((e) => e.batch_no?.startsWith('Download'));

  return (
    <div className="space-y-4">
      <div className="page-header">
        <h1 className="page-title">Download</h1>
      </div>
      <p className="text-sm text-muted2">
        Find an invoice in a client's TruFunding portal by invoice number, load number or customer and download its
        documents, or download every invoice's paperwork in a batch as one ZIP.
      </p>
      {error && (
        <p className="rounded-lg border border-red/30 bg-tag-overdue px-3 py-2 text-sm text-tag-overdue-fg">{error}</p>
      )}

      <div className="flex gap-1 border-b border-border" role="tablist">
        {(
          [
            ['invoice', 'Invoice documents'],
            ['make', 'Invoice'],
            ['batch', 'Batch download'],
            ['send', 'Batch stamp & email'],
            ['noa', 'NOA'],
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

      {tab === 'invoice' ? (
        <Section title="Download invoice documents" noPadding>
          <InvoiceDownloadPanel accounts={accounts} onDownloaded={() => void load()} />
        </Section>
      ) : tab === 'make' ? (
        <Section title="Make an invoice PDF" noPadding>
          <InvoiceGeneratePanel accounts={accounts} />
        </Section>
      ) : tab === 'send' ? (
        <Section title="Stamp and email a batch" noPadding>
          <BatchSendPanel accounts={accounts} onDownloaded={() => void load()} />
        </Section>
      ) : tab === 'noa' ? (
        <Section title="Download Notice of Assignment" noPadding>
          <NoaDownloadPanel accounts={accounts} />
        </Section>
      ) : (
        <Section title="Download a whole batch" noPadding>
          <BatchDownloadPanel accounts={accounts} onDownloaded={() => void load()} />
        </Section>
      )}

      <RecentUploads entries={downloads} title="Recent downloads" />
    </div>
  );
}
