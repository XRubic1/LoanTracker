/** The client-facing reserve breakdown: what the current balance is made of. Printed to PDF from the report. */
import type { ReserveBreakdown } from '@/lib/clientAnalysisApi';
import { formatMoney } from '@/lib/reserveAnalysis';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const us = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}` : '');
const cell = (s: string) => esc(s.trim() || '—');

export function reserveBreakdownHtml(client: string, asOf: string, b: ReserveBreakdown, autoPrint = true): string {
  const batchNet = b.batches.reduce((s, d) => s + d.net, 0);
  const summary =
    `<tr><td>${esc(b.release ? `Left after the ${us(b.release.date)} release` : 'Carried in')}</td><td class="r">${formatMoney(b.carried)}</td></tr>` +
    b.groups.map((g) => `<tr><td>${esc(g.label)} <span class="m">(${g.count})</span></td><td class="r">${formatMoney(g.total)}</td></tr>`).join('') +
    (b.batches.length ? `<tr><td>Funding batches, held less applied <span class="m">(${b.batches.length} days)</span></td><td class="r">${formatMoney(batchNet)}</td></tr>` : '');

  const groups = b.groups
    .map((g) => {
      const rows = g.items
        .map(
          (e) =>
            `<tr><td>${cell(us(e.date))}</td><td>${cell(e.invNo)}</td><td>${cell(e.loadNo)}</td><td>${cell(e.broker)}</td><td class="r">${formatMoney(e.amount)}</td></tr>`
        )
        .join('');
      const rest = g.restCount
        ? `<tr class="m"><td colspan="4">+ ${g.restCount} smaller ${g.restCount === 1 ? 'entry' : 'entries'}</td><td class="r">${formatMoney(g.restTotal)}</td></tr>`
        : '';
      return `<h2>${esc(g.label)}: ${formatMoney(g.total)}</h2>
<table><thead><tr><th>Date</th><th>INV #</th><th>Load #</th><th>Broker</th><th class="r">Amount</th></tr></thead><tbody>${rows}${rest}</tbody></table>`;
    })
    .join('');

  const batches = b.batches.length
    ? `<h2>Funding batches by day: ${formatMoney(batchNet)}</h2>
<div class="note">Reserve held on each funded batch, and the reserve applied against it.</div>
<table><thead><tr><th>Day</th><th class="r">Held</th><th class="r">Applied</th><th class="r">Net</th></tr></thead><tbody>${b.batches
        .map((d) => `<tr><td>${cell(us(d.date))}</td><td class="r">${formatMoney(d.held)}</td><td class="r">${formatMoney(d.applied)}</td><td class="r">${formatMoney(d.net)}</td></tr>`)
        .join('')}</tbody></table>`
    : '';

  const carried = b.carriedInvoices.length || b.carriedUnattributed !== 0
    ? `<h2>What the ${formatMoney(b.carried)} carried is made of</h2>
<table><thead><tr><th>INV #</th><th>Load #</th><th>Broker</th><th class="r">Reserve held</th></tr></thead><tbody>${b.carriedInvoices
        .map((h) => `<tr><td>${cell(h.invNo)}</td><td>${cell(h.loadNo)}</td><td>${cell(h.broker)}</td><td class="r">${formatMoney(h.net)}</td></tr>`)
        .join('')}${b.carriedUnattributed !== 0 ? `<tr class="m"><td colspan="3">Older invoices (before the history read)</td><td class="r">${formatMoney(b.carriedUnattributed)}</td></tr>` : ''}</tbody></table>`
    : '';

  const releaseLine = b.release
    ? `Last reserve release: ${us(b.release.date)} (${formatMoney(b.release.released)} released, ${formatMoney(b.release.balanceAfter)} remained).`
    : 'No reserve release in the history read.';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(client)} - Reserve breakdown</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: 'Segoe UI', system-ui, sans-serif; color: #1a1a1a; margin: 0; padding: 28px 36px; font-size: 12.5px; line-height: 1.4; }
  h1 { font-size: 20px; margin: 0; } .sub { color: #6b7280; margin: 2px 0 0; }
  h2 { font-size: 13.5px; margin: 16px 0 3px; }
  .head { border-bottom: 2px solid #e5e7eb; padding-bottom: 8px; }
  table { border-collapse: collapse; width: 100%; margin-top: 3px; }
  th { text-align: left; font-size: 11px; color: #6b7280; border-bottom: 1px solid #d1d5db; padding: 3px 6px; }
  td { padding: 3px 6px; border-bottom: 1px solid #eee; } .r { text-align: right; font-variant-numeric: tabular-nums; } th.r { text-align: right; }
  .m { color: #6b7280; } .note { color: #6b7280; font-size: 12px; }
  .summary td { font-size: 14px; padding: 5px 6px; }
  tfoot td { font-weight: 700; border-top: 2px solid #1a1a1a; border-bottom: 0; }
  tr { break-inside: avoid; }
  @media print { body { padding: 0; } @page { margin: 14mm; } }
</style></head><body>
<div class="head"><h1>${esc(client)} — Reserve balance breakdown</h1><div class="sub">As of ${esc(us(asOf) || asOf)} · ${esc(releaseLine)}</div></div>
<table class="summary"><tbody>${summary}</tbody>
<tfoot><tr><td>Current reserve balance</td><td class="r">${formatMoney(b.closing)}</td></tr></tfoot></table>
${groups}${batches}${carried}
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
