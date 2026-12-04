/**
 * The client profile as a printable page (the browser's print dialog: choose "Save as PDF").
 * Pure: it takes the figures the profile already shows and returns HTML. No network, no DOM.
 */
import { WEEKDAYS, type DayDollars } from './batchPattern';
import { compact } from './clientTrend';

export interface ProfileReport {
  name: string;
  /** Email, how they pay, client since. */
  subtitle: string;
  asOf: string;
  alerts: string[];
  /** `tone` colours the card's edge and number: red for a warning. */
  kpis: { label: string; value: string; sub?: string; tone?: 'red' }[];
  /** SVG strings drawn with the print colours. */
  charts: { title: string; svg: string }[];
  salesMonths: { month: string; sales: string; invoices: string }[];
  brokers: { name: string; percent: number; balance: number; over: boolean }[];
  insurance: string[];
  loans: { loan: string; provider: string; left: string; installment: string; paid: string; next: string }[];
  reserves: { amount: string; deducted: string; left: string; next: string }[];
  fuel: { payee: string; week: string; left: string }[];
  batches: { sentence: string; days: DayDollars } | null;
  /** Open A/R by age; null while it has not been read. */
  aging?: {
    parts: { label: string; amount: string; count: number; percent: string }[];
    oldest: { invoice: string; broker: string; open: string; age: string }[];
    /** What the AI found on the invoices over 45 days; undefined until it has been run. */
    review?: { note: string; items: { invoice: string; broker: string; open: string; age: string; issue: string; amount: string; payDate?: string; brokerOpen?: string; summary: string }[] };
  } | null;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const shortMoney = (n: number) => (n === 0 ? '—' : `$${compact(n)}`);

function table(head: string[], rows: string[][], right: number[] = [], cls = ''): string {
  if (rows.length === 0) return '';
  const cell = (v: string, i: number, tag: 'td' | 'th') => `<${tag}${right.includes(i) ? ' class="r"' : ''}>${esc(v)}</${tag}>`;
  return (
    `<table${cls ? ` class="${cls}"` : ''}><thead><tr>${head.map((h, i) => cell(h, i, 'th')).join('')}</tr></thead>` +
    `<tbody>${rows.map((r) => `<tr>${r.map((v, i) => cell(v, i, 'td')).join('')}</tr>`).join('')}</tbody></table>`
  );
}

function section(title: string, body: string): string {
  return body ? `<section><h2>${esc(title)}</h2>${body}</section>` : '';
}

function batchGrid(d: DayDollars): string {
  const weekend = d.totals[5] + d.totals[6] > 0;
  const cols = weekend ? WEEKDAYS.length : 5;
  const head = ['Week of', ...WEEKDAYS.slice(0, cols), 'Week total'];
  const rows = d.weeks.map((w) => [`${w.start.slice(5, 7)}/${w.start.slice(8, 10)}`, ...w.amounts.slice(0, cols).map(shortMoney), shortMoney(w.total)]);
  rows.push(['12 weeks', ...d.totals.slice(0, cols).map(shortMoney), shortMoney(d.total)]);
  return table(head, rows, Array.from({ length: cols + 1 }, (_, i) => i + 1), 'grid');
}

/** Labels that are not a problem get a grey pill, the rest a red one. */
const CALM_ISSUES = ['In process, no problem', 'Needs a look', 'No notes'];

export function profileReportHtml(m: ProfileReport): string {
  const kpis = m.kpis
    .map(
      (k) =>
        `<div class="kpi${k.tone === 'red' ? ' bad' : ''}"><div class="kl">${esc(k.label)}</div><div class="kv">${esc(k.value)}</div>${k.sub ? `<div class="ks">${esc(k.sub)}</div>` : ''}</div>`
    )
    .join('');
  const alerts = m.alerts.length
    ? `<div class="alert"><div class="at">Needs attention</div><ul>${m.alerts.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>`
    : '';
  const charts = m.charts.map((c) => `<div class="chart"><h3>${esc(c.title)}</h3>${c.svg}</div>`).join('');
  const sales = table(['Month', 'Sales', 'Invoices'], m.salesMonths.map((s) => [s.month, s.sales, s.invoices]), [1, 2]);
  const brokers = m.brokers.length
    ? `<div class="brokers">${m.brokers
        .map(
          (b) =>
            `<div class="br"><div class="brn">${esc(b.name + (b.over ? '  (over 20%)' : ''))}</div>` +
            `<div class="bar"><i class="${b.over ? 'over' : ''}" style="width:${Math.max(2, Math.min(100, b.percent)).toFixed(0)}%"></i></div>` +
            `<div class="brv${b.over ? ' over' : ''}">${b.percent.toFixed(0)}% · $${Math.round(b.balance).toLocaleString('en-US')}</div></div>`
        )
        .join('')}</div>`
    : '';
  const loans = table(['Loan', 'Provider', 'Left', 'Installment', 'Paid', 'Next due'], m.loans.map((l) => [l.loan, l.provider, l.left, l.installment, l.paid, l.next]), [2, 3, 4]);
  const reserves = table(['Reserve', 'Deducted', 'Left', 'Next'], m.reserves.map((r) => [r.amount, r.deducted, r.left, r.next]), [2]);
  const fuel = table(['Payee', 'Week', 'Left'], m.fuel.map((f) => [f.payee, f.week, f.left]), [2]);
  const aging = m.aging
    ? `<div class="ages">${m.aging.parts
        .map((p, i) => `<div class="age${i === 1 ? ' amber' : i === 2 ? ' bad' : ''}"><div class="kl">${esc(p.label)}</div><div class="kv">${esc(p.amount)}</div><div class="ks">${p.count} invoice${p.count === 1 ? '' : 's'} · ${esc(p.percent)}</div></div>`)
        .join('')}</div>` + table(['Oldest open invoice', 'Broker', 'Open', 'Age'], m.aging.oldest.map((o) => [o.invoice, o.broker, o.open, o.age]), [2, 3])
    : '';
  const review = m.aging?.review
    ? `<p class="note">${esc(m.aging.review.note)}</p>` +
      `<table class="wide"><thead><tr>${['Invoice', 'Broker', 'Open', 'Age', 'Issue', 'Pay date', 'Amount', 'Broker open (claims)', 'What the notes say']
        .map((h, i) => `<th${[2, 6, 7].includes(i) ? ' class="r"' : ''}>${esc(h)}</th>`)
        .join('')}</tr></thead><tbody>${m.aging.review.items
        .map(
          (r) =>
            `<tr><td><b>${esc(r.invoice)}</b></td><td>${esc(r.broker)}</td><td class="r">${esc(r.open)}</td><td>${esc(r.age)}</td>` +
            `<td><span class="pill${CALM_ISSUES.includes(r.issue) ? ' calm' : ''}">${esc(r.issue)}</span></td><td>${esc(r.payDate ?? '')}</td>` +
            `<td class="r">${esc(r.amount)}</td><td class="r">${esc(r.brokerOpen ?? '')}</td><td class="what">${esc(r.summary)}</td></tr>`
        )
        .join('')}</tbody></table>`
    : '';
  const insurance = m.insurance.length ? `<ul>${m.insurance.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : '';
  const batches = m.batches && m.batches.days.count > 0 ? `<p class="note">${esc(m.batches.sentence)}</p>${batchGrid(m.batches.days)}` : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(m.name)} - Client report</title>
<style>
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: 'Segoe UI', system-ui, -apple-system, sans-serif; color: #111827; margin: 0; padding: 28px 36px 40px; font-size: 12px; line-height: 1.45; }
  .head { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; padding-bottom: 10px; border-bottom: 3px solid #2f5fe0; margin-bottom: 14px; }
  h1 { font-size: 24px; letter-spacing: -.01em; margin: 0; line-height: 1.15; } .sub { color: #6b7280; margin-top: 3px; font-size: 11.5px; }
  .stamp { text-align: right; white-space: nowrap; } .stamp b { display: block; font-size: 9.5px; letter-spacing: .14em; text-transform: uppercase; color: #2f5fe0; } .stamp span { color: #4b5563; font-size: 11.5px; }
  h2 { display: flex; align-items: center; gap: 7px; font-size: 10.5px; letter-spacing: .12em; text-transform: uppercase; color: #374151; margin: 20px 0 7px; }
  h2::before { content: ''; width: 9px; height: 9px; border-radius: 2px; background: #2f5fe0; }
  h3 { font-size: 11px; letter-spacing: .04em; text-transform: uppercase; color: #6b7280; margin: 0 0 4px; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 9px; margin-bottom: 12px; }
  .kpi, .age { background: #f8fafc; border: 1px solid #e5e7eb; border-left: 3px solid #2f5fe0; border-radius: 6px; padding: 7px 10px; break-inside: avoid; }
  .kpi.bad, .age.bad { border-left-color: #dc2626; background: #fef2f2; } .age.amber { border-left-color: #d97706; background: #fffbeb; }
  .kpis .kpi:last-child:nth-child(4n+3) { grid-column: span 2; }
  table.wide td:first-child { white-space: nowrap; }
  .kl { font-size: 9px; text-transform: uppercase; letter-spacing: .09em; color: #6b7280; }
  .kv { font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.25; } .bad .kv { color: #b91c1c; } .amber .kv { color: #b45309; }
  .ks { font-size: 10.5px; color: #6b7280; }
  .alert { border: 1px solid #fecaca; border-left: 4px solid #dc2626; background: #fef2f2; border-radius: 6px; padding: 8px 12px; margin-bottom: 12px; break-inside: avoid; }
  .at { font-weight: 700; color: #b91c1c; font-size: 12px; } .alert ul { margin: 4px 0 0; padding-left: 18px; color: #1f2937; }
  table { border-collapse: collapse; width: 100%; margin: 4px 0 6px; font-variant-numeric: tabular-nums; }
  thead { display: table-header-group; } tr { break-inside: avoid; }
  th { background: #f1f5f9; font-size: 9.5px; letter-spacing: .06em; text-transform: uppercase; color: #475569; font-weight: 600; text-align: left; padding: 5px 8px; border-bottom: 1px solid #cbd5e1; }
  td { padding: 4px 8px; border-bottom: 1px solid #e5e7eb; text-align: left; vertical-align: top; } tbody tr:nth-child(even) td { background: #fafbfc; }
  .r { text-align: right; }
  table.wide { font-size: 10.5px; } table.wide th, table.wide td { padding: 4px 6px; } .what { color: #374151; min-width: 150px; }
  table.grid td, table.grid th { text-align: right; } table.grid td:first-child, table.grid th:first-child { text-align: left; }
  table.grid tbody tr:last-child td { font-weight: 700; border-top: 2px solid #94a3b8; background: #f1f5f9; }
  .pill { display: inline-block; white-space: nowrap; background: #fee2e2; color: #b91c1c; border-radius: 99px; padding: 1px 8px; font-size: 10px; font-weight: 600; } .pill.calm { background: #e5e7eb; color: #4b5563; }
  .charts { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 4px; }
  .chart { border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px 10px; break-inside: avoid; } .chart svg { width: 100%; height: auto; }
  .ages { display: grid; grid-template-columns: repeat(3, 1fr); gap: 9px; margin-bottom: 6px; }
  .brokers { display: grid; gap: 6px; } .br { display: grid; grid-template-columns: 1.7fr 1.3fr .9fr; gap: 10px; align-items: center; break-inside: avoid; }
  .brn { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .bar { background: #e5e7eb; border-radius: 99px; height: 7px; overflow: hidden; } .bar i { display: block; height: 100%; background: #2f5fe0; border-radius: 99px; } .bar i.over { background: #dc2626; }
  .brv { text-align: right; font-variant-numeric: tabular-nums; color: #374151; } .brv.over { color: #b91c1c; font-weight: 700; }
  .note { color: #6b7280; margin: 3px 0 5px; }
  section { break-inside: avoid-page; } ul { margin: 3px 0; padding-left: 18px; }
  .foot { display: none; }
  @media print {
    body { padding: 0; }
    @page { margin: 12mm 13mm 16mm; }
    .foot { display: block; position: fixed; bottom: -9mm; left: 0; right: 0; font-size: 9px; color: #9ca3af; text-align: center; }
    section.long { break-inside: auto; }
  }
</style></head><body>
<div class="head"><div><h1>${esc(m.name)}</h1><div class="sub">${esc(m.subtitle)}</div></div><div class="stamp"><b>Client report</b><span>As of ${esc(m.asOf)}</span></div></div>
${alerts}
<div class="kpis">${kpis}</div>
${charts ? `<div class="charts">${charts}</div>` : ''}
${sales ? section('Sales by month', sales) : ''}
${section('Open A/R by age (from invoice date)', aging)}
${section('Invoices over 45 days: issues found in the notes', review)}
${section('Biggest brokers', brokers)}
${section('Insurance and accidents', insurance)}
${section('Loans', loans)}
${section('Reserve deductions', reserves)}
${section('Fuel / AAA payments', fuel)}
${section('Batches: dollars sent each day, last 12 weeks', batches)}
<div class="foot">${esc(m.name)} · Client report · As of ${esc(m.asOf)}</div>
<script>window.onload = function () { setTimeout(function () { window.print(); }, 250); };</script>
</body></html>`;
}

/** Open the report in a new window and bring up the print dialog (Save as PDF). */
export function printClientProfile(model: ProfileReport): void {
  if (typeof window === 'undefined') return;
  const w = window.open('', '_blank');
  if (!w) return;
  w.document.open();
  w.document.write(profileReportHtml(model));
  w.document.close();
}
