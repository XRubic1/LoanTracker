/** The client-facing reserve breakdown: what the current balance is made of. Printed to PDF from the report. */
import type { ReserveBreakdown } from '@/lib/clientAnalysisApi';
import { formatMoney } from '@/lib/reserveAnalysis';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const us = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}` : '');
const cell = (s: string) => esc(s.trim() || '—');

export function reserveBreakdownHtml(client: string, asOf: string, b: ReserveBreakdown, autoPrint = true): string {
  const sinceTotal = b.since.reduce((s, e) => s + e.amount, 0);
  const since = b.since
    .map(
      (e) =>
        `<tr><td>${cell(us(e.date))}</td><td>${cell(e.activity || e.description)}</td><td>${cell(e.invNo)}</td><td>${cell(e.loadNo)}</td><td>${cell(e.broker)}</td><td class="r">${formatMoney(e.amount)}</td></tr>`
    )
    .join('');
  const carried = b.carriedInvoices
    .map(
      (h) =>
        `<tr><td>${cell(h.invNo)}</td><td>${cell(h.loadNo)}</td><td>${cell(h.broker)}</td><td class="r">${h.invoiceAmount ? formatMoney(h.invoiceAmount) : '—'}</td><td class="r">${formatMoney(h.net)}</td></tr>`
    )
    .join('');
  const releaseLine = b.release
    ? `After the last reserve release on ${us(b.release.date)} (${formatMoney(b.release.released)} released), ${formatMoney(b.release.balanceAfter)} remained.`
    : `No reserve release in the history read; the balance carried in was ${formatMoney(b.carried)}.`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(client)} - Reserve breakdown</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: 'Segoe UI', system-ui, sans-serif; color: #1a1a1a; margin: 0; padding: 28px 36px; font-size: 13px; line-height: 1.45; }
  h1 { font-size: 20px; margin: 0; } .sub { color: #6b7280; margin: 2px 0 12px; }
  h2 { font-size: 14px; margin: 18px 0 4px; }
  .head { border-bottom: 2px solid #e5e7eb; padding-bottom: 8px; }
  .total { font-size: 16px; font-weight: 700; margin: 10px 0 0; }
  table { border-collapse: collapse; width: 100%; margin-top: 4px; }
  th { text-align: left; font-size: 11px; color: #6b7280; border-bottom: 1px solid #d1d5db; padding: 4px 6px; }
  td { padding: 4px 6px; border-bottom: 1px solid #eee; } .r { text-align: right; font-variant-numeric: tabular-nums; }
  tfoot td { font-weight: 700; border-top: 2px solid #1a1a1a; border-bottom: 0; }
  tr { break-inside: avoid; } .note { color: #6b7280; font-size: 12px; margin-top: 6px; }
  @media print { body { padding: 0; } @page { margin: 14mm; } }
</style></head><body>
<div class="head"><h1>${esc(client)} — Reserve balance breakdown</h1><div class="sub">As of ${esc(us(asOf) || asOf)}</div>
<div class="total">Current reserve balance: ${formatMoney(b.closing)}</div></div>

<h2>1. Balance carried from the last release: ${formatMoney(b.carried)}</h2>
<div class="note">${esc(releaseLine)}</div>
${
  carried
    ? `<table><thead><tr><th>INV #</th><th>Load #</th><th>Broker</th><th class="r">Invoice amount</th><th class="r">Reserve held</th></tr></thead><tbody>${carried}</tbody>
<tfoot><tr><td colspan="4">Invoices listed</td><td class="r">${formatMoney(b.carriedInvoices.reduce((s, h) => s + h.net, 0))}</td></tr></tfoot></table>`
    : ''
}
${b.carriedUnattributed !== 0 ? `<div class="note">${formatMoney(b.carriedUnattributed)} of this balance comes from invoices older than the history read.</div>` : ''}

<h2>2. Movements since the release: ${formatMoney(sinceTotal)}</h2>
${
  since
    ? `<table><thead><tr><th>Date</th><th>Activity</th><th>INV #</th><th>Load #</th><th>Broker</th><th class="r">Amount</th></tr></thead><tbody>${since}</tbody>
<tfoot><tr><td colspan="5">Total since the release</td><td class="r">${formatMoney(sinceTotal)}</td></tr></tfoot></table>`
    : '<div class="note">No movements since the release.</div>'
}

<h2>Total</h2>
<table><tbody><tr><td>Carried from the last release</td><td class="r">${formatMoney(b.carried)}</td></tr>
<tr><td>Movements since</td><td class="r">${formatMoney(sinceTotal)}</td></tr></tbody>
<tfoot><tr><td>Current reserve balance</td><td class="r">${formatMoney(b.carried + sinceTotal)}</td></tr></tfoot></table>
${autoPrint ? '<script>window.onload = function () { setTimeout(function () { window.print(); }, 250); };</script>' : ''}
</body></html>`;
}

/** Open the breakdown in a new window and bring up the print dialog (Save as PDF). */
export function printReserveBreakdown(client: string, asOf: string, b: ReserveBreakdown): void {
  if (typeof window === 'undefined') return;
  const w = window.open('', '_blank');
  if (!w) return;
  w.document.open();
  w.document.write(reserveBreakdownHtml(client, asOf, b));
  w.document.close();
}
