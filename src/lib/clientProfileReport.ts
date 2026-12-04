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
  kpis: { label: string; value: string; sub?: string }[];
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
    review?: { note: string; items: { invoice: string; broker: string; open: string; age: string; issue: string; amount: string; brokerOpen?: string; summary: string }[] };
  } | null;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const shortMoney = (n: number) => (n === 0 ? '—' : `$${compact(n)}`);

function table(head: string[], rows: string[][], right: number[] = []): string {
  if (rows.length === 0) return '';
  const cell = (v: string, i: number, tag: 'td' | 'th') => `<${tag}${right.includes(i) ? ' class="r"' : ''}>${esc(v)}</${tag}>`;
  return (
    `<table><thead><tr>${head.map((h, i) => cell(h, i, 'th')).join('')}</tr></thead>` +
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
  return table(head, rows, Array.from({ length: cols + 1 }, (_, i) => i + 1));
}

export function profileReportHtml(m: ProfileReport): string {
  const kpis = m.kpis
    .map((k) => `<div class="kpi"><div class="kl">${esc(k.label)}</div><div class="kv">${esc(k.value)}</div>${k.sub ? `<div class="ks">${esc(k.sub)}</div>` : ''}</div>`)
    .join('');
  const alerts = m.alerts.length ? `<div class="alert"><b>Needs attention</b><ul>${m.alerts.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>` : '';
  const charts = m.charts.map((c) => `<div class="chart"><h3>${esc(c.title)}</h3>${c.svg}</div>`).join('');
  const sales = table(['Month', 'Sales', 'Invoices'], m.salesMonths.map((s) => [s.month, s.sales, s.invoices]), [1, 2]);
  const brokers = table(
    ['Broker', 'Share of A/R', 'Balance'],
    m.brokers.map((b) => [b.name + (b.over ? '  (over 20%)' : ''), `${b.percent.toFixed(0)}%`, `$${Math.round(b.balance).toLocaleString('en-US')}`]),
    [1, 2]
  );
  const loans = table(['Loan', 'Provider', 'Left', 'Installment', 'Paid', 'Next due'], m.loans.map((l) => [l.loan, l.provider, l.left, l.installment, l.paid, l.next]), [2, 3, 4]);
  const reserves = table(['Reserve', 'Deducted', 'Left', 'Next'], m.reserves.map((r) => [r.amount, r.deducted, r.left, r.next]), [2]);
  const fuel = table(['Payee', 'Week', 'Left'], m.fuel.map((f) => [f.payee, f.week, f.left]), [2]);
  const aging = m.aging
    ? table(['Open A/R', 'Amount', 'Invoices', 'Share'], m.aging.parts.map((p) => [p.label, p.amount, String(p.count), p.percent]), [1, 2, 3]) +
      table(['Oldest open invoice', 'Broker', 'Open', 'Age'], m.aging.oldest.map((o) => [o.invoice, o.broker, o.open, o.age]), [2, 3])
    : '';
  const review = m.aging?.review
    ? `<p class="note">${esc(m.aging.review.note)}</p>` +
      table(
        ['Invoice', 'Broker', 'Open', 'Age', 'Issue', 'Amount', 'Broker open (claims)', 'What the notes say'],
        m.aging.review.items.map((r) => [r.invoice, r.broker, r.open, r.age, r.issue, r.amount, r.brokerOpen ?? '', r.summary]),
        [2, 6]
      )
    : '';
  const insurance = m.insurance.length ? `<ul>${m.insurance.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : '';
  const batches = m.batches && m.batches.days.count > 0 ? `<p>${esc(m.batches.sentence)}</p>${batchGrid(m.batches.days)}` : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(m.name)} - Client report</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: 'Segoe UI', system-ui, sans-serif; color: #1a1a1a; margin: 0; padding: 26px 34px; font-size: 12.5px; line-height: 1.45; }
  h1 { font-size: 21px; margin: 0; } .sub { color: #6b7280; margin: 2px 0 12px; }
  h2 { font-size: 13px; margin: 16px 0 5px; padding-bottom: 3px; border-bottom: 1px solid #e5e7eb; } h3 { font-size: 12px; margin: 0 0 3px; }
  .head { border-bottom: 2px solid #e5e7eb; padding-bottom: 8px; margin-bottom: 12px; }
  .kpis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 10px; }
  .kpi { border: 1px solid #e5e7eb; border-radius: 6px; padding: 6px 9px; } .kl { font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: #6b7280; }
  .kv { font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; } .ks { font-size: 11px; color: #6b7280; }
  .alert { border: 1px solid #fca5a5; background: #fef2f2; color: #b91c1c; border-radius: 6px; padding: 6px 10px; margin-bottom: 10px; } .alert ul { margin: 3px 0 0; padding-left: 18px; color: #1a1a1a; }
  table { border-collapse: collapse; width: 100%; margin: 3px 0 6px; font-variant-numeric: tabular-nums; }
  th, td { padding: 3px 6px; border-bottom: 1px solid #eee; text-align: left; } th { font-size: 11px; color: #6b7280; font-weight: 600; } .r { text-align: right; }
  .charts { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; } .chart { break-inside: avoid; }
  .note { color: #6b7280; margin: 3px 0; }
  section { break-inside: avoid; } ul { margin: 3px 0; padding-left: 18px; }
  @media print { body { padding: 0; } @page { margin: 13mm; } }
</style></head><body>
<div class="head"><h1>${esc(m.name)}</h1><div class="sub">${esc(m.subtitle)}${m.subtitle ? ' · ' : ''}As of ${esc(m.asOf)}</div></div>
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
