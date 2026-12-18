/**
 * One client's trend analysis: the figures, the plain-language findings and the SVG charts. The same strings are
 * shown on screen and printed (Export PDF), so the two always agree. Pure: no network, no DOM.
 */
import {
  assess,
  buildRows,
  compareSales,
  SALES_AVERAGE_MONTHS,
  weeklyBalances,
  WEEKS_SHOWN,
  type AnalysisSettings,
  type DailyRow,
  type MonthRow,
  type SalesCompare,
} from '@/lib/clientAnalysis';

export interface Point {
  label: string;
  value: number;
}

export interface TrendModel {
  client: string;
  asOf: string;
  stats: { label: string; value: string }[];
  /** Plain sentences saying what the numbers mean. */
  findings: string[];
  /** Warnings the app raises for this client (empty when none). */
  warnings: string[];
  /** Closing A/R at the end of each week, oldest first (weeks without history are left out). */
  weekly: Point[];
  /** Closing A/R for each of the last 90 days. */
  daily: Point[];
  /** Sales per month, oldest first. */
  monthlySales: Point[];
  /** Average A/R per month, oldest first. */
  monthlyBalance: Point[];
  /** Batches submitted per weekday, Monday first (only when the batches were read). */
  weekdayBatches?: Point[];
  /** Batches submitted per week, oldest first. */
  weeklyBatches?: Point[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_DAYS = 90;
const MONTHS_CHARTED = 6;

export const compact = (n: number): string => {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${Number((abs / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1))}M`;
  if (abs >= 1_000) return `${sign}${Number((abs / 1_000).toFixed(abs >= 100_000 ? 0 : 1))}K`;
  return `${sign}${Math.round(abs)}`;
};
const whole = (n: number) => Math.round(n).toLocaleString('en-US');
const pct = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(1)}%`;
const md = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}`;
const monthName = (key: string) =>
  new Date(key.slice(0, 7) + '-01T00:00:00Z').toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });

function describeSales(name: string, vs: SalesCompare, against: string): string {
  const way = vs.verdict === 'growing' ? 'ahead of' : vs.verdict === 'falling' ? 'behind' : 'in line with';
  const part = vs.partial ? ' so far' : '';
  return `${name} sales${part} are ${whole(vs.current)}, ${way} ${against} (${whole(vs.baseline)})${
    vs.percent != null ? `: ${pct(vs.percent)}` : ''
  }.`;
}

export function buildTrendModel(
  client: string,
  data: { daily: DailyRow[]; months: MonthRow[]; settings: AnalysisSettings },
  asOf: string
): TrendModel {
  const daily = [...data.daily].sort((a, b) => a.day.localeCompare(b.day));
  const latest = daily[daily.length - 1] ?? null;
  const health = assess(daily, data.months, asOf);
  const findings: string[] = [];
  const stats: TrendModel['stats'] = [];

  let weekly: Point[] = [];
  if (latest) {
    const balances = weeklyBalances(daily, latest);
    weekly = balances.flatMap((b, i) => {
      if (b == null) return [];
      const end = new Date(Date.parse(latest.day + 'T00:00:00Z') - (WEEKS_SHOWN - 1 - i) * 7 * DAY_MS).toISOString().slice(0, 10);
      return [{ label: `Wk ${i + 1} · ${md(end)}`, value: b }];
    });
    stats.push({ label: 'A/R balance now', value: whole(latest.ar_balance) });
    const first = balances[0];
    if (first != null && first > 0) {
      const change = ((latest.ar_balance - first) / first) * 100;
      stats.push({ label: 'Week 1 → Week 6', value: `${pct(change)} (${latest.ar_balance >= first ? '+' : '−'}${whole(Math.abs(latest.ar_balance - first))})` });
      findings.push(
        `A/R is ${Math.abs(change) < 10 ? 'steady' : change > 0 ? 'growing' : 'falling'}: ${whole(first)} in Week 1 and ${whole(latest.ar_balance)} now (${pct(change)}).`
      );
    }
  }

  const recent = daily.filter((r) => r.day >= new Date(Date.parse(asOf + 'T00:00:00Z') - DAILY_DAYS * DAY_MS).toISOString().slice(0, 10));
  const dailyPoints = recent.map((r) => ({ label: md(r.day), value: r.ar_balance }));
  if (recent.length > 1) {
    const high = recent.reduce((a, b) => (b.ar_balance > a.ar_balance ? b : a));
    const low = recent.reduce((a, b) => (b.ar_balance < a.ar_balance ? b : a));
    stats.push({ label: `High (${recent.length} days)`, value: `${whole(high.ar_balance)} on ${md(high.day)}` });
    stats.push({ label: `Low (${recent.length} days)`, value: `${whole(low.ar_balance)} on ${md(low.day)}` });
  }
  if (health.change7) stats.push({ label: 'Last 7 days', value: `${health.change7.amount >= 0 ? '+' : '−'}${whole(Math.abs(health.change7.amount))}${health.change7.percent != null ? ` (${pct(health.change7.percent)})` : ''}` });
  if (health.change30) stats.push({ label: 'Last 30 days', value: `${health.change30.amount >= 0 ? '+' : '−'}${whole(Math.abs(health.change30.amount))}${health.change30.percent != null ? ` (${pct(health.change30.percent)})` : ''}` });

  const rows = buildRows(data.months, daily, data.settings, asOf).slice(-MONTHS_CHARTED);
  const monthlySales = rows.flatMap((r) => (r.sales.value != null ? [{ label: monthName(r.month), value: r.sales.value }] : []));
  const monthlyBalance = rows.flatMap((r) => (r.avgBalance.value != null ? [{ label: monthName(r.month), value: r.avgBalance.value }] : []));

  const salesOf = (back: number) => {
    const d = new Date(Date.UTC(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)) - 1 - back, 1)).toISOString().slice(0, 10);
    return data.months.find((m) => m.month === d)?.sales ?? null;
  };
  const monthLength = new Date(Date.UTC(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)), 0)).getUTCDate();
  const earlier = Array.from({ length: SALES_AVERAGE_MONTHS }, (_, i) => salesOf(i + 1)).filter((v): v is number => v != null);
  const vsAverage = compareSales(salesOf(0), earlier, Number(asOf.slice(8, 10)) < monthLength);
  const nov = compareSales(salesOf(1), salesOf(2) != null ? [salesOf(2) as number] : [], false);
  const thisName = monthName(asOf);
  const lastName = monthName(new Date(Date.UTC(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)) - 2, 1)).toISOString());
  const prevName = monthName(new Date(Date.UTC(Number(asOf.slice(0, 4)), Number(asOf.slice(5, 7)) - 3, 1)).toISOString());
  if (vsAverage) findings.push(describeSales(thisName, vsAverage, `the average of the previous ${vsAverage.basedOn} months`));
  if (nov) findings.push(describeSales(lastName, nov, prevName));
  if (health.compare?.balance?.percent != null) {
    const b = health.compare.balance;
    findings.push(`Last month's average A/R was ${whole(b.last)} against ${whole(b.baseline)} for the ${health.compare.basedOn} months before (${pct(b.percent as number)}).`);
  }
  if (findings.length === 0) findings.push('Not enough saved history yet for a trend. Press “Update now” to read more.');

  return { client, asOf, stats, findings, warnings: health.review, weekly, daily: dailyPoints, monthlySales, monthlyBalance };
}

// --- Charts (SVG strings) ---

const W = 640;
const H = 210;
const PAD = { left: 52, right: 14, top: 18, bottom: 34 };

export interface ChartColors {
  ink: string;
  muted: string;
  grid: string;
  line: string;
  /** The credit-limit line; falls back to `muted`. */
  limit?: string;
}
export const SCREEN_COLORS: ChartColors = { ink: 'currentColor', muted: '#8a8f98', grid: 'rgba(128,128,128,.25)', line: '#3b6ef0', limit: '#d99a2b' };
export const PRINT_COLORS: ChartColors = { ink: '#1a1a1a', muted: '#6b7280', grid: '#e5e7eb', line: '#1d4ed8', limit: '#b45309' };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function frame(points: Point[], colors: ChartColors, zeroBased: boolean, extra: number[] = []) {
  const values = [...points.map((p) => p.value), ...extra];
  let min = zeroBased ? Math.min(0, ...values) : Math.min(...values);
  let max = Math.max(...values);
  if (!zeroBased) {
    const slack = (max - min || Math.abs(max) || 1) * 0.12;
    min -= slack;
    max += slack;
    // A balance cannot go below zero, so the axis does not either.
    if (values.every((v) => v >= 0)) min = Math.max(0, min);
  } else if (max === min) max = min + 1;
  const iw = W - PAD.left - PAD.right;
  const ih = H - PAD.top - PAD.bottom;
  const y = (v: number) => PAD.top + ih - ((v - min) / (max - min)) * ih;
  const grid = [0, 1, 2, 3]
    .map((k) => {
      const v = min + ((max - min) * k) / 3;
      return `<line x1="${PAD.left}" x2="${W - PAD.right}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="${colors.grid}" stroke-width="1"/>` +
        `<text x="${PAD.left - 6}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end" font-size="10" fill="${colors.muted}">${compact(v)}</text>`;
    })
    .join('');
  return { iw, ih, y, grid };
}

const wrap = (inner: string, title: string) =>
  `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(title)}" xmlns="http://www.w3.org/2000/svg" font-family="Segoe UI, system-ui, sans-serif">${inner}</svg>`;

/** A line with dots; `dots` also writes each value above its dot (use for a handful of points). */
export function lineChartSvg(points: Point[], colors: ChartColors, title: string, dots: boolean, limit?: number | null, crossed?: { label: string; days: number } | null): string {
  if (points.length < 2) return '';
  const hasLimit = limit != null && limit > 0;
  const { iw, y, grid } = frame(points, colors, false, hasLimit ? [limit] : []);
  const x = (i: number) => PAD.left + (i / (points.length - 1)) * iw;
  const path = points.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const area = `${x(0).toFixed(1)},${H - PAD.bottom} ${path} ${x(points.length - 1).toFixed(1)},${H - PAD.bottom}`;
  const step = Math.max(1, Math.ceil(points.length / 8));
  const labels = points
    .map((p, i) =>
      i % step === 0 || i === points.length - 1
        ? `<text x="${x(i).toFixed(1)}" y="${H - 14}" text-anchor="middle" font-size="10" fill="${colors.muted}">${esc(p.label)}</text>`
        : ''
    )
    .join('');
  const marks = dots
    ? points
        .map(
          (p, i) =>
            `<circle cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="3.5" fill="${colors.line}"/>` +
            `<text x="${x(i).toFixed(1)}" y="${(y(p.value) - 8).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="${colors.ink}">${compact(p.value)}</text>`
        )
        .join('')
    : (() => {
        const lastAt = points.length - 1;
        const hi = points.reduce((a, b, i) => (b.value > points[a].value ? i : a), 0);
        const lo = points.reduce((a, b, i) => (b.value < points[a].value ? i : a), 0);
        // The newest value always gets a dot; the high is skipped when it is about the same, so the two labels do not collide.
        const nearLast = (i: number) => i === lastAt || Math.abs(points[i].value - points[lastAt].value) <= Math.abs(points[lastAt].value) * 0.06 || lastAt - i <= 5;
        const picks = [...new Set([lastAt, ...[hi, lo].filter((i) => !nearLast(i))])];
        return picks
          .map((i) => {
            const above = i !== lo || i === lastAt;
            const anchor = i === lastAt ? 'end' : 'middle';
            const tx = i === lastAt ? x(i) + 4 : x(i);
            return (
              `<circle cx="${x(i).toFixed(1)}" cy="${y(points[i].value).toFixed(1)}" r="3" fill="${colors.line}"/>` +
              `<text x="${tx.toFixed(1)}" y="${(y(points[i].value) + (above ? -7 : 14)).toFixed(1)}" text-anchor="${anchor}" font-size="10" font-weight="600" fill="${colors.ink}">${compact(points[i].value)}</text>`
            );
          })
          .join('');
      })();
  // The credit limit: a thin dashed line across the chart with its amount at the left end, just above the line.
  const limitColor = colors.limit ?? colors.muted;
  const crossAt = hasLimit && crossed ? points.findIndex((p) => p.label === crossed.label) : -1;
  // Where A/R went over the limit: a thin line from the axis to the top of the chart, a dot where it meets the limit
  // line, and the date with the days since, written above the plot so the A/R line never covers it.
  let crossMark = '';
  if (crossAt >= 0 && crossed) {
    // The line runs from the last point under the limit to the first one over it; the crossing is where it meets the limit.
    const before = points[crossAt - 1]?.value;
    const after = points[crossAt].value;
    const t = before != null && after > before && before <= (limit as number) ? Math.min(1, Math.max(0, ((limit as number) - before) / (after - before))) : 1;
    const cx = crossAt > 0 ? x(crossAt - 1) + t * (x(crossAt) - x(crossAt - 1)) : x(crossAt);
    const cy = y(limit as number);
    const right = cx < W * 0.7;
    const note = `Over limit ${esc(crossed.label)} · ${crossed.days} day${crossed.days === 1 ? '' : 's'}`;
    crossMark =
      `<line x1="${cx.toFixed(1)}" x2="${cx.toFixed(1)}" y1="${PAD.top - 2}" y2="${H - PAD.bottom}" stroke="${limitColor}" stroke-width="1" stroke-dasharray="4 4" opacity=".75"/>` +
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="${limitColor}" opacity=".22"/>` +
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.5" fill="${limitColor}"/>` +
      `<text x="${(cx + (right ? 5 : -5)).toFixed(1)}" y="${PAD.top - 5}" text-anchor="${right ? 'start' : 'end'}" font-size="10" font-weight="600" fill="${limitColor}">${note}</text>`;
  }
  const limitLine = hasLimit
    ? `<line x1="${PAD.left}" x2="${W - PAD.right}" y1="${y(limit).toFixed(1)}" y2="${y(limit).toFixed(1)}" stroke="${limitColor}" stroke-width="1" stroke-dasharray="4 4" opacity=".75"/>` +
      `<text x="${PAD.left + 4}" y="${(y(limit) - 4).toFixed(1)}" font-size="10" font-weight="600" fill="${limitColor}">Limit ${compact(limit)}</text>`
    : '';
  return wrap(
    `${grid}${limitLine}${crossMark}<polygon points="${area}" fill="${colors.line}" opacity=".08"/><polyline points="${path}" fill="none" stroke="${colors.line}" stroke-width="${hasLimit ? 1.5 : 2}" stroke-linejoin="round" stroke-linecap="round"/>${marks}${labels}`,
    title
  );
}

/** The same scale `lineChartSvg` draws with, so something laid over the chart (a hover marker) lands on the line. */
export function lineChartScale(points: Point[], limit?: number | null) {
  const hasLimit = limit != null && limit > 0;
  const { iw, y } = frame(points, SCREEN_COLORS, false, hasLimit ? [limit] : []);
  return { width: W, height: H, left: PAD.left, inner: iw, x: (i: number) => PAD.left + (i / Math.max(1, points.length - 1)) * iw, y };
}

/** Bars from zero, each with its value on top. */
export function barChartSvg(points: Point[], colors: ChartColors, title: string): string {
  if (points.length === 0) return '';
  const { iw, y, grid } = frame(points, colors, true);
  const slot = iw / points.length;
  const bar = Math.min(54, slot * 0.6);
  const base = y(0);
  const bars = points
    .map((p, i) => {
      const cx = PAD.left + slot * (i + 0.5);
      const top = y(Math.max(p.value, 0));
      const height = Math.max(1, Math.abs(y(p.value) - base));
      return (
        `<rect x="${(cx - bar / 2).toFixed(1)}" y="${(p.value >= 0 ? top : base).toFixed(1)}" width="${bar.toFixed(1)}" height="${height.toFixed(1)}" rx="2" fill="${colors.line}" opacity="${i === points.length - 1 ? 1 : 0.7}"/>` +
        `<text x="${cx.toFixed(1)}" y="${((p.value >= 0 ? top : base + height) + (p.value >= 0 ? -5 : 12)).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="${colors.ink}">${compact(p.value)}</text>` +
        `<text x="${cx.toFixed(1)}" y="${H - 14}" text-anchor="middle" font-size="10" fill="${colors.muted}">${esc(p.label)}</text>`
      );
    })
    .join('');
  return wrap(`${grid}${bars}`, title);
}

export interface TrendCharts {
  title: string;
  svg: string;
}

/** The charts to show, skipping any without enough data. */
export function trendCharts(model: TrendModel, colors: ChartColors, creditLimit?: number | null, crossed?: { label: string; days: number } | null): TrendCharts[] {
  return [
    { title: 'A/R balance by week', svg: lineChartSvg(model.weekly, colors, 'A/R balance by week', true) },
    { title: `A/R balance, last ${model.daily.length} days`, svg: lineChartSvg(model.daily, colors, 'A/R balance by day', false, creditLimit, crossed) },
    { title: 'Sales by month', svg: barChartSvg(model.monthlySales, colors, 'Sales by month') },
    { title: 'Average A/R balance by month', svg: barChartSvg(model.monthlyBalance, colors, 'Average A/R balance by month') },
    { title: 'Batches by weekday (last 6 months)', svg: model.weekdayBatches?.some((p) => p.value > 0) ? barChartSvg(model.weekdayBatches, colors, 'Batches by weekday') : '' },
    { title: 'Batches per week', svg: model.weeklyBatches?.some((p) => p.value > 0) ? barChartSvg(model.weeklyBatches, colors, 'Batches per week') : '' },
  ].filter((c) => c.svg);
}

/** A page for the browser's print dialog (choose "Save as PDF"). */
export function trendReportHtml(model: TrendModel): string {
  const charts = trendCharts(model, PRINT_COLORS)
    .map((c) => `<section class="chart"><h2>${esc(c.title)}</h2>${c.svg}</section>`)
    .join('');
  const stats = model.stats.map((s) => `<tr><td>${esc(s.label)}</td><td class="r">${esc(s.value)}</td></tr>`).join('');
  const findings = model.findings.map((f) => `<li>${esc(f)}</li>`).join('');
  const warnings = model.warnings.map((w) => `<li>${esc(w)}</li>`).join('');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(model.client)} - Trend analysis</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: 'Segoe UI', system-ui, sans-serif; color: #1a1a1a; margin: 0; padding: 28px 36px; font-size: 13px; line-height: 1.45; }
  h1 { font-size: 20px; margin: 0; } .sub { color: #6b7280; margin: 2px 0 14px; }
  h2 { font-size: 13px; margin: 0 0 4px; }
  .head { border-bottom: 2px solid #e5e7eb; padding-bottom: 8px; margin-bottom: 14px; }
  table { border-collapse: collapse; width: 100%; max-width: 460px; margin-bottom: 12px; }
  td { padding: 4px 6px; border-bottom: 1px solid #eee; } td.r { text-align: right; font-variant-numeric: tabular-nums; }
  ul { margin: 6px 0 12px; padding-left: 18px; } .warn { color: #b91c1c; font-weight: 600; }
  .chart { break-inside: avoid; margin: 0 0 12px; }
  @media print { body { padding: 0; } @page { margin: 14mm; } }
</style></head><body>
<div class="head"><h1>${esc(model.client)} — Trend analysis</h1><div class="sub">As of ${esc(model.asOf)}</div></div>
${warnings ? `<ul class="warn">${warnings}</ul>` : ''}
<h2>What the numbers say</h2><ul>${findings}</ul>
<table>${stats}</table>
${charts}
<script>window.onload = function () { setTimeout(function () { window.print(); }, 250); };</script>
</body></html>`;
}

/** Open the report in a new window and bring up the print dialog (Save as PDF). */
export function printClientTrend(model: TrendModel): void {
  if (typeof window === 'undefined') return;
  const w = window.open('', '_blank');
  if (!w) return;
  w.document.open();
  w.document.write(trendReportHtml(model));
  w.document.close();
}
