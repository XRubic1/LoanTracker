import { useEffect, useState } from 'react';
import { buildInvoicePdf, parseMoney } from '@/lib/invoicePdf';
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

interface Form {
  carrierName: string;
  invoiceNumber: string;
  date: string;
  debtorName: string;
  debtorAddress: string;
  loadNumber: string;
  amount: string;
  total: string;
}
const EMPTY: Form = { carrierName: '', invoiceNumber: '', date: '', debtorName: '', debtorAddress: '', loadNumber: '', amount: '', total: '' };

/** Type an invoice or load number, pick the invoice, and download it as a PDF made from the invoice template. */
export function InvoiceGeneratePanel({ accounts }: { accounts: PortalAccount[] }) {
  const [accountId, setAccountId] = useState<number | ''>(accounts[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [matches, setMatches] = useState<PortalInvoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);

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

  /** Opens the invoice's details in editable fields, filled from the portal. */
  const open = async (invoice: PortalInvoice) => {
    if (accountId === '') return;
    setBusy(invoice.invoiceKey);
    setError(null);
    setDone(null);
    try {
      const header = await fetchInvoiceHeader({ accountId, invoice });
      const amount = invoice.amount.toFixed(2);
      setForm({
        carrierName: header.carrierName,
        invoiceNumber: invoice.invoiceNo,
        date: invoice.invoiceDate?.slice(0, 10) ?? new Date().toISOString().slice(0, 10),
        debtorName: header.debtorName || invoice.debtorName,
        debtorAddress: header.debtorAddress,
        loadNumber: invoice.poId,
        amount,
        total: amount,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the invoice');
    } finally {
      setBusy(null);
    }
  };

  const blank = () => {
    setDone(null);
    setError(null);
    setForm({ ...EMPTY, carrierName: accounts.find((a) => a.id === accountId)?.label ?? '', date: new Date().toISOString().slice(0, 10) });
  };

  const set = (key: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => (f ? { ...f, [key]: e.target.value } : f));

  const download = async () => {
    if (!form) return;
    const amount = parseMoney(form.amount);
    const total = form.total.trim() ? parseMoney(form.total) : amount;
    if (!form.carrierName.trim()) return setError('Carrier name is required.');
    if (!form.invoiceNumber.trim()) return setError('Invoice number is required.');
    if (Number.isNaN(amount) || Number.isNaN(total)) return setError('Amount and total must be numbers.');
    setBusy(-1);
    setError(null);
    setDone(null);
    try {
      const bytes = await buildInvoicePdf({
        carrierName: form.carrierName.trim(),
        invoiceNumber: form.invoiceNumber.trim(),
        date: form.date,
        debtorName: form.debtorName.trim(),
        debtorAddress: form.debtorAddress,
        loadNumber: form.loadNumber.trim(),
        amount,
        total,
      });
      const fileName = `Invoice_${form.invoiceNumber.trim()}.pdf`;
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
      <form onSubmit={(e) => void search(e)} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto_auto]">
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
        <button type="button" onClick={blank} className="rounded-lg border border-border px-4 py-2 text-sm text-accent hover:border-accent">
          Blank invoice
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
                    onClick={() => void open(m)}
                    className="rounded-lg btn-primary px-3 py-1 text-xs disabled:opacity-60"
                  >
                    {busy === m.invoiceKey ? 'Loading…' : 'Open & edit'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {form && (
        <div className="space-y-3 rounded-lg border border-border p-3">
          <p className="text-xs text-muted">Change anything, then download. Nothing is saved to the portal.</p>
          <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className={labelClass}>Carrier name</label>
            <input value={form.carrierName} onChange={set('carrierName')} className={inputClass} />
          </div>
          <div>
            <label className={labelClass}>Invoice #</label>
            <input value={form.invoiceNumber} onChange={set('invoiceNumber')} className={inputClass} />
          </div>
          <div className="sm:col-span-2">
            <label className={labelClass}>Bill to (broker)</label>
            <input value={form.debtorName} onChange={set('debtorName')} className={inputClass} />
          </div>
          <div>
            <label className={labelClass}>Date</label>
            <input type="date" value={form.date} onChange={set('date')} className={inputClass} />
          </div>
          <div className="sm:col-span-2">
            <label className={labelClass}>Broker address</label>
            <input value={form.debtorAddress} onChange={set('debtorAddress')} className={inputClass} />
          </div>
          <div>
            <label className={labelClass}>Load # (PO)</label>
            <input value={form.loadNumber} onChange={set('loadNumber')} className={inputClass} />
          </div>
          <div>
            <label className={labelClass}>Amount</label>
            <input value={form.amount} onChange={set('amount')} className={inputClass} />
          </div>
          <div>
            <label className={labelClass}>Total</label>
            <input value={form.total} onChange={set('total')} className={inputClass} />
          </div>
          </div>
          <button type="button" disabled={busy != null} onClick={() => void download()} className="rounded-lg btn-primary px-5 py-2 text-sm disabled:opacity-60">
            {busy === -1 ? 'Making…' : 'Download invoice PDF'}
          </button>
        </div>
      )}
    </div>
  );
}
