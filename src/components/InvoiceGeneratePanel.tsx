import { useEffect, useState } from 'react';
import { buildInvoicePdf } from '@/lib/invoicePdf';
import {
  fetchInvoiceHeader,
  saveBlob,
  searchPortalInvoices,
  type PortalAccount,
  type PortalInvoice,
} from '@/lib/portalUpload';

const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Type an invoice or load number, pick the invoice, and download it as a PDF made from the invoice template. */
export function InvoiceGeneratePanel({ accounts }: { accounts: PortalAccount[] }) {
  const [accountId, setAccountId] = useState<number | ''>(accounts[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [matches, setMatches] = useState<PortalInvoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (accountId === '' && accounts[0]) setAccountId(accounts[0].id);
  }, [accounts, accountId]);

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = query.trim();
    if (accountId === '' || !text) return;
    setSearching(true);
    setError(null);
    setDone(null);
    try {
      // The number may be an invoice number or a load (PO) number: look for both.
      const [byInvoice, byLoad] = await Promise.all([
        searchPortalInvoices({ accountId, invoice: text }),
        searchPortalInvoices({ accountId, poId: text }),
      ]);
      const seen = new Set<number>();
      const found = [...byInvoice.invoices, ...byLoad.invoices].filter((i) => !seen.has(i.invoiceKey) && seen.add(i.invoiceKey));
      setMatches(found);
    } catch (err) {
      setMatches(null);
      setError(err instanceof Error ? err.message : 'Search failed');
    } finally {
      setSearching(false);
    }
  };

  const download = async (invoice: PortalInvoice) => {
    if (accountId === '') return;
    setBusy(invoice.invoiceKey);
    setError(null);
    setDone(null);
    try {
      const header = await fetchInvoiceHeader({ accountId, invoice });
      const bytes = await buildInvoicePdf({
        carrierName: header.carrierName,
        invoiceNumber: invoice.invoiceNo,
        date: invoice.invoiceDate ?? new Date().toISOString().slice(0, 10),
        debtorName: header.debtorName || invoice.debtorName,
        debtorAddress: header.debtorAddress,
        loadNumber: invoice.poId,
        amount: invoice.amount,
      });
      const fileName = `Invoice_${invoice.invoiceNo}.pdf`;
      saveBlob(new Blob([bytes as BlobPart], { type: 'application/pdf' }), fileName);
      setDone(`Saved ${fileName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not make the invoice');
    } finally {
      setBusy(null);
    }
  };

  if (accounts.length === 0) {
    return (
      <div className="px-4 py-8 text-center text-[12px] text-muted">
        No client has a portal login yet. Set one up on the Clients tab.
      </div>
    );
  }

  return (
    <div className="space-y-4 px-4 py-4">
      <form onSubmit={(e) => void search(e)} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <div>
          <label className={labelClass}>Client</label>
          <select
            value={accountId}
            onChange={(e) => {
              setAccountId(Number(e.target.value));
              setMatches(null);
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
          <label className={labelClass}>Invoice # or Load #</label>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="33473 or 4284182" className={inputClass} />
        </div>
        <button type="submit" disabled={searching || !query.trim()} className="rounded-lg btn-primary px-4 py-2 text-sm disabled:opacity-60">
          {searching ? 'Searching…' : 'Find'}
        </button>
      </form>

      {error && <p className="text-sm text-red">{error}</p>}
      {done && <p className="text-sm text-green">{done}</p>}

      {matches && (
        <div className="space-y-2">
          {matches.length === 0 && <p className="text-sm text-red">No invoice found. Check the number and the client.</p>}
          {matches.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {matches.map((m) => (
                <li key={m.invoiceKey} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm">
                  <span className="w-20 font-semibold text-ink">#{m.invoiceNo}</span>
                  <span className="min-w-0 flex-1 truncate text-ink">{m.debtorName}</span>
                  <span className="text-xs text-muted">Load {m.poId || '—'}</span>
                  <span className="text-xs text-muted">{m.invoiceDate ?? ''}</span>
                  <span className="text-xs text-muted">{money(m.amount)}</span>
                  <button
                    type="button"
                    disabled={busy != null}
                    onClick={() => void download(m)}
                    className="rounded-lg btn-primary px-3 py-1 text-xs disabled:opacity-60"
                  >
                    {busy === m.invoiceKey ? 'Making…' : 'Download invoice'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
