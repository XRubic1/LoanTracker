/**
 * Whether an invoice's rate confirmation and its bill of lading agree: the reference numbers the rate con gives
 * should be on the BOL, and the BOL's dates should fall in the rate con's pickup and delivery dates.
 */
import type { ReadPage } from '@/lib/batchReading';
import { labelOf, labelPages, type LabelExample } from '@/lib/pageLabels';
import { inReadingOrder, rateConPages, type PdfPage, type Stop } from '@/lib/rateCon';
import { parseDates, showDate, tokens } from '@/lib/stopTimes';

export interface Paperwork {
  /**
   * `matched`: a rate con reference is on the BOL. `mismatch`: none is. `scan`: no BOL text, but pages are
   * pictures. `norefs`: a BOL, but the rate con gave no reference. `none`: no BOL at all.
   */
  status: 'matched' | 'mismatch' | 'scan' | 'norefs' | 'none';
  /** Rate con references found on the BOL, and those that were not. */
  matched: string[];
  missing: string[];
  /** Set when the BOL's dates fall outside the rate con's. */
  dates?: { bol: string[]; from: string; to: string };
  bolPages: number;
  pictures: number;
}

const alnum = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/** BOL pages: those whose heading says so, which a rate con that merely mentions a BOL does not. */
function bolPages(pages: ReadPage[], taught?: Taught): PdfPage[] {
  const labels = labelPages(pages, taught);
  return rateConPages(pages).filter((page) => labelOf(labels, page.file, page.page) === 'BOL');
}

/** What people labelled before, and the broker the pages are of. */
type Taught = { examples: LabelExample[]; broker: string };

export function checkPaperwork(pages: ReadPage[], stops: Stop[], loads: (string | null | undefined)[], taught?: Taught): Paperwork {
  const bol = bolPages(pages, taught);
  // Pages after the invoice with no text at all: a BOL may be among them, but cannot be read.
  const pictures = inReadingOrder(pages)
    .slice(1)
    .filter(({ page }) => !page.invoice && page.lines.every((line) => line.trim() === '')).length;
  const base = { matched: [], missing: [], bolPages: bol.length, pictures };
  if (bol.length === 0) return { ...base, status: pictures > 0 ? 'scan' : 'none' };

  const wanted = new Map<string, string>();
  for (const value of [...stops.flatMap((s) => (s.refs ?? []).map((r) => r.value)), ...loads]) {
    if (value && alnum(value).length >= 4) wanted.set(alnum(value), value);
  }
  const text = bol.flatMap((p) => p.lines).join('\n');
  const written = tokens(text);
  const found = [...wanted].filter(([key]) => written.has(key) || alnum(text).includes(key));
  const missing = [...wanted].filter(([key]) => !found.some(([k]) => k === key)).map(([, value]) => value);

  const rcDates = stops.flatMap((s) => (s.date ? [s.date] : [])).sort();
  const bolDates = [...new Set(parseDates(text))].sort();
  const dates =
    rcDates.length && bolDates.length
      ? { bol: bolDates, from: shift(rcDates[0], -1), to: shift(rcDates[rcDates.length - 1], 1) }
      : undefined;
  const outside = dates && !dates.bol.some((d) => d >= dates.from && d <= dates.to);
  return {
    ...base,
    status: wanted.size === 0 ? 'norefs' : found.length > 0 ? 'matched' : 'mismatch',
    matched: found.map(([, value]) => value),
    missing,
    dates: outside ? dates : undefined,
  };
}

/** What to tell the person, one line each; empty when there is nothing to say. */
export function paperworkNotes(work: Paperwork): { tone: 'ok' | 'warn' | 'muted'; text: string }[] {
  const notes: { tone: 'ok' | 'warn' | 'muted'; text: string }[] = [];
  if (work.status === 'matched') notes.push({ tone: 'ok', text: `BOL carries the rate con's ${work.matched[0]}` });
  if (work.status === 'mismatch') {
    notes.push({ tone: 'warn', text: `None of the rate con's references (${work.missing.slice(0, 3).join(', ')}) is on the BOL` });
  }
  if (work.status === 'norefs') notes.push({ tone: 'muted', text: 'BOL found; the rate con gave no reference to match' });
  if (work.status === 'scan') notes.push({ tone: 'muted', text: 'Pages after the rate con are scans; a BOL among them cannot be read yet' });
  if (work.dates) {
    notes.push({
      tone: 'warn',
      text: `BOL date${work.dates.bol.length > 1 ? 's' : ''} ${work.dates.bol.map(showDate).join(', ')} outside the rate con's ${showDate(work.dates.from)} to ${showDate(work.dates.to)}`,
    });
  }
  return notes;
}
