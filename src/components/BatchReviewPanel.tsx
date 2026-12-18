/**
 * Review batches: pick a day to see every client's batches with how far each review is, then open a processed batch
 * in a big window and go through its invoices with the rate con on one side and the BOLs / other documents on the other. What the batch check looks at (amounts,
 * load number, email domains, pickup and delivery, broker) is marked right on the pages.
 */
import { brokerAddresses, formatPhone } from '@/lib/contactFormat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { atMost } from '@/lib/inBatches';
import { BatchDayList, rowKey, type DayRow } from '@/components/BatchDayList';
import { parseReviewLink, reviewUrl, type ReviewLink } from '@/lib/reviewLink';
import { useBrokerKnowledge } from '@/hooks/useBrokerKnowledge';
import { loadRules } from '@/lib/rateConRulesDb';
import { useUiV2 } from '@/lib/uiV2';
import { loadInvoiceLengths } from '@/lib/invoiceLength';
import { checkPolicies, holdsInvoice, loadPolicies, mergeResults, policiesFor, stampPages, type Policy, type PolicyResult, type RateConRead } from '@/lib/policies';
import { useWebServices } from '@/hooks/useWebServices';
import { autoWeb, effectiveWeb, webTag } from '@/lib/brokerWebStatus';
import { useBatchWebLookups } from '@/hooks/useBatchWebLookups';
import { judgeWeb } from '@/lib/brokerWeb';
import { useBatchStanding } from '@/hooks/useBatchStanding';
import { standingLines } from '@/lib/batchLimits';
import { invoiceKeyOf } from '@/lib/invoiceKey';
import { CopyText } from '@/components/CopyText';
import { AiCheck } from '@/components/AiCheck';
import { formatCost, totalUsage } from '@/lib/aiCost';
import { readCache, writeCache } from '@/lib/hubCache';
import type { LogStep } from '@/lib/checkLog';
import { checkItems } from '@/lib/policyDoc';
import { drawBolPages } from '@/lib/readInvoiceDocs';
import { inScope, loadMyClientIds, otherTeams, type ReviewScope } from '@/lib/reviewScope';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { FloatingWindow } from '@/components/FloatingWindow';
import { businessDay, type DayBatch } from '@/lib/batchMonitor';
import { readBatchInvoice, type ReadPage, type RuleBook } from '@/lib/batchReading';
import { carrierKey, markInvoicePages } from '@/lib/invoiceLength';
import { fetchDayBatches, fetchInvoiceDocuments, fetchPortalUploads, searchPortalInvoices, type PortalAccount } from '@/lib/portalUpload';
import { bytesOf, isReadable, isTiff, tiffAsPdf } from '@/lib/readInvoiceDocs';
import { pdfPageText, type PdfPageText } from '@/lib/pdfText';
import { ocrPdfPages, stopOcr } from '@/lib/ocr';
import type { Segment } from '@/lib/rateConRules';
import type { BrokerFact } from '@/lib/brokerKnowledge';
import { brokerKey } from '@/lib/rateConRules';
import { useBatchBrokers } from '@/hooks/useBatchBrokers';
import type { SystemDomains } from '@/lib/systemDomains';
import type { FactorsoftBroker } from '@/lib/brokerFactorsoft';
import { createPortal } from 'react-dom';
import { usePopOutWindow } from '@/components/PopOutWindow';
import { defaultRvEmails, rvBodyHtml, rvBodyText, rvGroups, rvLoads, rvRouting, rvSubject, type RvLoad } from '@/lib/rateVerification';
import { useAuth } from '@/contexts/AuthContext';
import { claimIsActive, copyIssuesEmail, issueRows, issuesSubject, type InvoiceReview, type IssueRow, type ReviewStatus } from '@/lib/invoiceReviews';
import { loadClaims, loadClientEmail, loadReviews, saveReview, touchClaim, type BatchClaim } from '@/lib/invoiceReviewsDb';
import { mailtoAddresses } from '@/lib/paperworkClientEmail';
import { copyRich, loadTeamEmails, mailtoLink, withLoadNumbers } from '@/lib/batchEmail';
import { classifyPages, findMarks, MARKS, termsFor, type MarkKind, type PageKind, type Term } from '@/lib/reviewPages';

const inputClass = 'border border-border bg-surface px-2 py-1.5 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
const buttonClass = 'border border-border px-2.5 py-1 text-xs text-ink hover:border-accent disabled:opacity-40';
const money = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

interface ReviewPage {
  key: string;
  file: string;
  page: number;
  kind: PageKind;
  /** No text could be read from the page (a picture), so its kind is unknown. */
  scan: boolean;
  /** Extra clockwise degrees that stand the page upright (a sideways BOL), found from its text or by reading the scan. */
  turn: number;
}

interface Check {
  state: 'ok' | 'bad' | 'unknown';
  text: string;
  /** What the system has and what the rate con shows, side by side in the bar above the pages. */
  system?: string;
  rateCon?: string;
}

interface Loaded {
  /** Whether the rate con's rate and load number agree with what was billed and the system's load. */
  checks: { rate: Check; load: Check; carrier: Check };
  pages: ReviewPage[];
  /** Which kinds of marked words each page has (by page key), so a key press can go to the next page that has one. */
  markPages: Map<string, Set<MarkKind>>;
  docs: Map<string, PDFDocumentProxy>;
  terms: Term[];
  /** What the reader found, for the strip above the pages. */
  found: { kind: MarkKind; text: string }[];
  note: string | null;
  /** Where the words of scanned pages (read by text recognition) sit, by page key. */
  segments: Map<string, Segment[]>;
  /** Scanned pages still waiting to be read. */
  scanning: number;
  /** What the page analysis was made from, kept so it can be made again once scans are read. */
  base: { read: ReadPage[]; problems: string[]; /** The load number the system has for the invoice. */ portalLoad: string };
}

const OCR_MAX_PAGES = 10;
/** How many invoices after the one on screen are prepared in advance. */
const AHEAD = 5;
const pageKey = (p: { file: string; page: number }) => `${p.file}#${p.page}`;
/** Where a finished AI check is kept in this browser. */
const checkName = (accountId: number, invoiceKey: number) => `aicheck:${accountId}:${invoiceKey}`;
/** Where the AI's sorting of an invoice's pages is kept. */
const sortName = (accountId: number, invoiceKey: number) => `aisort:${accountId}:${invoiceKey}`;
interface SavedSort {
  at: number;
  cost?: number;
  model?: string;
  /** Page key and what the AI stamped it as. */
  stamps: [string, PageKind][];
}
/** Everything the AI has cost on one batch, every run counted, including repeats and runs that failed half way. */
interface Spend {
  sort: number;
  check: number;
  /** Runs whose cost could not be told, so it is not in the sums. */
  unknown: number;
}
const spendName = (accountId: number, transKey: number) => `aispend:${accountId}:${transKey}`;
/** One addition at a time, so two invoices finishing together are both counted. */
let spendQueue: Promise<unknown> = Promise.resolve();
function addSpend(name: string, job: 'sort' | 'check', cost: number | undefined): Promise<Spend> {
  const next = spendQueue.then(async () => {
    const total: Spend = { ...((await readCache<Spend>(name))?.value ?? { sort: 0, check: 0, unknown: 0 }) };
    if (cost == null) total.unknown += 1;
    else total[job] += cost;
    await writeCache(name, total);
    return total;
  });
  spendQueue = next.catch(() => {});
  return next;
}
/** Estimated dollars of the questions asked; undefined when it cannot be told. */
function costOfSteps(log: LogStep[]): number | undefined {
  const total = totalUsage(log.map((s) => ({ model: s.model, calls: 1, input: s.input, output: s.output })));
  // An answer that came without its model or token counts has no known cost, not a cost of nothing.
  return total.unpriced || log.some((s) => !s.model || !(s.input + s.output)) ? undefined : total.cost;
}
/** Scanned pages read so far, by invoice, so going back to an invoice does not read them again. */
const ocrCache = new Map<string, Map<string, PdfPageText>>();
/** Pages of invoices whose reading was interrupted, so they are not read twice. */
const ocrPartial = new Map<string, Map<string, PdfPageText>>();


const NO_TERMS: Term[] = [];

type DayInvoice = DayBatch['invoices'][number];

type SortBy = 'inv' | 'debtor' | 'load';
const SORTS: [SortBy, string][] = [['inv', 'Invoice #'], ['debtor', 'Debtor'], ['load', 'Load #']];

/** The batch's invoices in the order picked; invoices with no value for it (a missing load number) go last either way. */
function sortInvoices(list: DayInvoice[], by: SortBy, desc: boolean): DayInvoice[] {
  const value = (r: DayInvoice) => (by === 'inv' ? r.invoice_no : by === 'debtor' ? r.customer : r.po ?? '').trim();
  return [...list].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    if (!x !== !y) return x ? -1 : 1;
    const order = x.localeCompare(y, 'en', { numeric: true, sensitivity: 'base' });
    return desc ? -order : order;
  });
}

/** Sort the pages of what was read, find what the batch check reads on them, and say what is still to do. */
function analyze(base: Loaded['base'], docs: Map<string, PDFDocumentProxy>, account: PortalAccount, invoice: DayInvoice, rules: RuleBook, invoiceLengths: Record<string, number>, ocr: Map<string, PdfPageText> | null): Loaded {
  const po = base.portalLoad.trim();
  const read = base.read.map((p) => (ocr?.has(pageKey(p)) ? { ...p, ...ocr.get(pageKey(p))!, scanned: true } : p));
  const length = invoiceLengths[carrierKey(account.label)] ?? 1;
  const pages = markInvoicePages(read, length);
  const kinds = classifyPages(pages, length);
  let reading = null;
  try {
    reading = readBatchInvoice(pages, invoice.customer, account.label, rules, po, invoice.amount);
  } catch {
    // The pages are still shown, only without what the reader would have marked.
  }
  const terms = termsFor({ rateCon: reading?.rateCon ?? null, billedAmount: invoice.amount, invoiceNo: invoice.invoice_no, portalLoad: po });
  const markPages = new Map<string, Set<MarkKind>>();
  pages.forEach((p, i) => {
    if (kinds[i] === 'invoice') return;
    const set = new Set<MarkKind>();
    for (const line of p.lines) for (const m of findMarks(line, terms)) set.add(m.kind);
    if (set.size) markPages.set(pageKey(p), set);
  });
  const rc = reading?.rateCon;
  const found: Loaded['found'] = [{ kind: 'billed', text: `billed ${money(invoice.amount)}` }];
  if (rc?.amount) found.push({ kind: 'amount', text: `rate con ${money(rc.amount)}` });
  if (po) found.push({ kind: 'load', text: `system load ${po}` });
  if (rc?.load && rc.load !== po) found.push({ kind: 'load', text: `rate con load ${rc.load}` });
  for (const d of rc?.domains ?? []) found.push({ kind: 'domain', text: d.domain });
  for (const s of rc?.stops ?? []) found.push({ kind: 'stop', text: `${s.type === 'pickup' ? 'PU' : 'DEL'} ${s.place}${s.zip ? ' ' + s.zip : ''}` });
  if (rc?.broker) found.push({ kind: 'broker', text: rc.broker });
  if (rc?.carrier) found.push({ kind: 'carrier', text: `carrier ${rc.carrier}` });
  const waiting = !ocr && read.some((p) => p.lines.length === 0);
  const withSides = (check: Check, system: string, rateCon: string | null | undefined): Check => ({ ...check, system, rateCon: rateCon ?? '' });
  const clean = (v: string) => v.toUpperCase().replace(/^#/, '').replace(/[^A-Z0-9]/g, '');
  let rate: Check;
  if (rc?.amount != null) {
    rate = Math.abs(rc.amount - invoice.amount) < 0.005 ? { state: 'ok', text: money(rc.amount) } : { state: 'bad', text: `rate con ${money(rc.amount)} · billed ${money(invoice.amount)}` };
  } else if (reading?.amountOk) rate = { state: 'ok', text: money(invoice.amount) };
  else rate = { state: 'unknown', text: waiting ? 'reading scans…' : 'not read from the rate con' };
  let load: Check;
  const [sys, rcl] = [clean(po), clean(rc?.load ?? '')];
  if (sys && rcl) load = sys === rcl || sys.includes(rcl) || rcl.includes(sys) ? { state: 'ok', text: po } : { state: 'bad', text: `rate con ${rc!.load} · system ${po}` };
  else if (reading?.loadOk === true) load = { state: 'ok', text: rc?.load ?? po };
  else if (reading?.loadOk === false) load = { state: 'bad', text: 'does not match the system' };
  else if (rcl && !sys) load = { state: 'unknown', text: `rate con ${rc!.load} · none in the system` };
  else load = { state: 'unknown', text: !rcl && waiting ? 'reading scans…' : !sys ? 'no load number in the system' : 'not read from the rate con' };
  let carrier: Check;
  if (rc?.carrier) carrier = reading?.carrierOk ? { state: 'ok', text: rc.carrier } : { state: 'bad', text: `rate con: ${rc.carrier}` };
  else carrier = { state: 'unknown', text: waiting ? 'reading scans…' : 'not read from the rate con' };
  // When the reader confirmed the billed amount on the page without taking it as the rate, that amount is what the rate con shows.
  rate = withSides(rate, `billed ${money(invoice.amount)}`, rc?.amount != null ? money(rc.amount) : rate.state === 'ok' ? money(invoice.amount) : null);
  load = withSides(load, po, rc?.load ?? (load.state === 'ok' ? po : null));
  carrier = withSides(carrier, account.label, rc?.carrier);
  const textless = read.filter((p) => p.lines.length === 0).length;
  const scanning = ocr ? 0 : Math.min(textless, OCR_MAX_PAGES);
  const segments = new Map<string, Segment[]>();
  if (ocr) for (const p of read) if (ocr.has(pageKey(p))) segments.set(pageKey(p), p.segments);
  const note = base.problems.length
    ? `Could not open: ${base.problems.join(', ')}`
    : scanning
      ? `Reading ${scanning} scanned page${scanning === 1 ? '' : 's'}… the rate con and marks appear when done.`
      : read.length === 0
        ? 'No PDF documents on this invoice.'
        : textless === read.length
          ? 'These documents are scans and no text could be read from them, so nothing can be marked.'
          : null;
  return { pages: pages.map((p, i) => ({ key: pageKey(p), file: p.file, page: p.page, kind: kinds[i], scan: !p.lines.some((l) => l.trim() !== ''), turn: (p as { turn?: number }).turn ?? 0 })), markPages, docs, terms, found, note, segments, scanning, base, checks: { rate, load, carrier } };
}

/**
 * Pages drawn into a pop-out window cannot use the fonts the PDF reader loads into the main window (they show as boxes), so while
 * the paperwork is popped out the letters are drawn by the reader itself. That is slower, so it is only done then.
 */
let drawLettersItself = false;

/** Download one invoice's documents and work out what to mark. Scanned pages are read afterwards, see readScans. */
async function loadInvoice(account: PortalAccount, invoice: DayInvoice, rules: RuleBook, invoiceLengths: Record<string, number>): Promise<Loaded> {
  const lookup = invoice.po?.trim()
    ? Promise.resolve(invoice.po.trim())
    : searchPortalInvoices({ accountId: account.id, invoice: invoice.invoice_no })
        .then(({ invoices }) => invoices.find((i) => i.invoiceKey === invoice.invoice_key)?.poId?.trim() ?? '')
        .catch(() => '');
  const files = await fetchInvoiceDocuments({ accountId: account.id, invoice: { invoiceKey: invoice.invoice_key, invoiceNo: invoice.invoice_no }, want: isReadable, reuse: true });
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const docs = new Map<string, PDFDocumentProxy>();
  const read: ReadPage[] = [];
  const problems: string[] = [];
  try {
    for (const listed of files) {
      try {
        const file: { file_name: string; blob: Blob | null } = isTiff(listed) ? await tiffAsPdf(listed) : listed;
        if (!file.blob || !/\.pdf$/i.test(file.file_name)) continue;
        const bytes = await bytesOf(file.blob);
        const text = await pdfPageText(bytes, 80);
        docs.set(file.file_name, await pdfjs.getDocument({ data: bytes.slice(), disableFontFace: drawLettersItself }).promise);
        text.forEach((p, i) => read.push({ file: file.file_name, page: i + 1, ...p }));
      } catch {
        problems.push(listed.file_name);
      }
    }
  } catch (err) {
    for (const d of docs.values()) void d.destroy();
    throw err;
  }
  return analyze({ read, problems, portalLoad: await lookup }, docs, account, invoice, rules, invoiceLengths, ocrCache.get(`${account.id}:${invoice.invoice_key}`) ?? null);
}

/** Read the scanned pages by text recognition and sort and mark the invoice again with what they say. */
async function readScans(loaded: Loaded, account: PortalAccount, invoice: DayInvoice, rules: RuleBook, invoiceLengths: Record<string, number>, stillWanted: () => boolean): Promise<Loaded | null> {
  const wanted = loaded.base.read.filter((p) => p.lines.length === 0).slice(0, OCR_MAX_PAGES);
  const cacheKey = `${account.id}:${invoice.invoice_key}`;
  const found = ocrPartial.get(cacheKey) ?? new Map<string, PdfPageText>();
  ocrPartial.set(cacheKey, found);
  for (const file of new Set(wanted.map((p) => p.file))) {
    const doc = loaded.docs.get(file);
    if (!doc || !stillWanted()) continue;
    const numbers = wanted.filter((p) => p.file === file && !found.has(pageKey(p))).map((p) => p.page);
    for (const [number, text] of await ocrPdfPages(await doc.getData(), numbers, stillWanted)) found.set(pageKey({ file, page: number }), text);
  }
  if (!stillWanted()) return null;
  ocrPartial.delete(cacheKey);
  ocrCache.set(cacheKey, found);
  return analyze(loaded.base, loaded.docs, account, invoice, rules, invoiceLengths, found);
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
  kind: MarkKind;
}

/** One page drawn on a canvas when it scrolls near, with the checked words marked over it. */
/** A box given as fractions of the page, turned the way the page is turned (clockwise, in quarter turns). */
function turnBox(x: number, y: number, w: number, h: number, turn: number): [number, number, number, number] {
  if (turn === 90) return [1 - y - h, x, h, w];
  if (turn === 180) return [1 - x - w, 1 - y - h, w, h];
  if (turn === 270) return [y, 1 - x - w, h, w];
  return [x, y, w, h];
}

function PageView({ doc, number, width, rotation: paneRotation, auto, terms, shown, segments, pageId, moves }: { doc: PDFDocumentProxy; number: number; width: number; rotation: number; auto: number; terms: Term[]; shown: Set<MarkKind>; segments?: Segment[]; pageId: string; moves?: [string, () => void][] }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  // This one page turned by hand (on top of the pane's turn and the automatic one).
  const [extra, setExtra] = useState(0);
  const rotation = (paneRotation + extra) % 360;
  const [height, setHeight] = useState(Math.round(width * 1.294));
  const [boxes, setBoxes] = useState<Box[]>([]);

  useEffect(() => {
    const node = holder.current;
    if (!node) return;
    const watch = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: '600px 0px' });
    watch.observe(node);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (!near || width < 50) return;
    let alive = true;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        const page = await doc.getPage(number);
        const turn = (((page.rotate + auto + rotation) % 360) + 360) % 360;
        const base = page.getViewport({ scale: 1, rotation: turn });
        const viewport = page.getViewport({ scale: width / base.width, rotation: turn });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const el = canvas.current;
        if (!el || !alive) return;
        el.width = Math.round(viewport.width * dpr);
        el.height = Math.round(viewport.height * dpr);
        setHeight(Math.round(viewport.height));
        const ctx = el.getContext('2d');
        if (!ctx) return;
        task = page.render({ canvasContext: ctx, viewport, transform: [dpr, 0, 0, dpr, 0, 0], intent: 'display' });
        await task.promise;
        if (!alive) return;
        const out: Box[] = [];
        if (segments) {
          // A scan: the words were found by text recognition, as fractions of the page as it is drawn upright.
          for (const seg of segments) {
            for (const mark of findMarks(seg.text, terms)) {
              const len = Math.max(1, seg.text.length);
              const [x, y, w, h] = turnBox(seg.x + (seg.w * mark.start) / len, seg.y, (seg.w * (mark.end - mark.start)) / len, seg.h, rotation);
              out.push({ left: x * viewport.width - 1, top: y * viewport.height - 1, width: w * viewport.width + 2, height: h * viewport.height + 2, kind: mark.kind });
            }
          }
          if (alive) setBoxes(out);
          return;
        }
        const content = await page.getTextContent();
        for (const item of content.items) {
          if (!('str' in item) || !item.str.trim()) continue;
          const marks = findMarks(item.str, terms);
          if (marks.length === 0) continue;
          const t = pdfjs.Util.transform(viewport.transform, item.transform) as number[];
          const length = item.str.length;
          const along = [t[0], t[1]].map((v) => v / (Math.hypot(t[0], t[1]) || 1));
          const run = item.width * viewport.scale;
          const rise = [t[2], t[3]];
          for (const mark of marks) {
            const from = (mark.start / length) * run;
            const to = (mark.end / length) * run;
            const xs = [t[4] + along[0] * from, t[4] + along[0] * to, t[4] + along[0] * from + rise[0], t[4] + along[0] * to + rise[0]];
            const ys = [t[5] + along[1] * from, t[5] + along[1] * to, t[5] + along[1] * from + rise[1], t[5] + along[1] * to + rise[1]];
            const [left, top] = [Math.min(...xs), Math.min(...ys)];
            out.push({ left: left - 1, top: top - 1, width: Math.max(...xs) - left + 2, height: Math.max(...ys) - top + 2, kind: mark.kind });
          }
        }
        if (alive) setBoxes(out);
      } catch {
        // A page that will not draw stays blank; a cancelled draw is not an error.
      }
    })();
    return () => {
      alive = false;
      task?.cancel();
    };
  }, [near, doc, number, width, rotation, auto, terms, segments]);

  return (
    <div ref={holder} data-page={pageId} className="group relative mx-auto mb-2 bg-white shadow" style={{ width, height }}>
      <div className="absolute right-1 top-1 z-10 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
        <button type="button" onClick={() => setExtra((e) => (e + 90) % 360)} className="rounded bg-black/70 px-2 py-0.5 text-[10px] text-white" title="Turn this page only">↻ Turn</button>
        {moves && (<>
          {moves.map(([label, run]) => (
            <button key={label} type="button" onClick={run} className="rounded bg-black/70 px-2 py-0.5 text-[10px] text-white">
              {label}
            </button>
          ))}
        </>)}
      </div>
      <canvas ref={canvas} style={{ width, height }} className="block" />
      {boxes
        .filter((b) => shown.has(b.kind))
        .map((b, i) => (
          <div key={i} data-mark={b.kind} className="pointer-events-none absolute rounded-sm" style={{ left: b.left, top: b.top, width: b.width, height: b.height, background: MARKS[b.kind].color, mixBlendMode: 'multiply', borderBottom: `2px solid ${MARKS[b.kind].color.replace(/[\d.]+\)$/, '0.75)')}` }} title={MARKS[b.kind].label} />
        ))}
    </div>
  );
}

type Filter = PageKind | 'all' | 'rest';
const FILTERS: [Filter, string][] = [['rc', 'Rate con'], ['rest', 'BOL & unsure'], ['invoice', 'Invoice'], ['all', 'All']];
const inFilter = (kind: PageKind, f: Filter) => (f === 'all' ? true : f === 'rest' ? kind === 'bol' || kind === 'other' : kind === f);

/** One side of the split: what it shows, zoom and turn, and the pages. */
function Pane({ pages, docs, terms, shown, start, segments, onMove, jump, order }: { /** Set when both sides show every document but the invoice: from the first page down, or from the last page down. */ order?: 'down' | 'up'; pages: ReviewPage[]; docs: Map<string, PDFDocumentProxy>; terms: Term[]; shown: Set<MarkKind>; start: Filter; segments: Map<string, Segment[]>; onMove: (key: string, to: PageKind) => void; jump?: { key: string; n: number; kinds?: MarkKind[]; text?: string } }) {
  const [filter, setFilter] = useState<Filter>(start);
  const [target, setTarget] = useState<{ key: string; n: number; kinds?: MarkKind[]; text?: string } | null>(null);
  const [zoom, setZoom] = useState(100);
  const [rotation, setRotation] = useState(0);
  const [space, setSpace] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const watch = new ResizeObserver(() => setSpace(node.clientWidth));
    watch.observe(node);
    setSpace(node.clientWidth);
    return () => watch.disconnect();
  }, []);
  // Alt + scroll wheel: jump to the next or previous page instead of scrolling a little.
  useEffect(() => {
    const node = box.current;
    if (!node) return;
    let lockedUntil = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.altKey) return;
      e.preventDefault();
      const delta = e.deltaY || e.deltaX;
      // One wheel turn sends many events: act on the first, ignore the rest while the jump runs.
      if (!delta || Date.now() < lockedUntil) return;
      lockedUntil = Date.now() + 350;
      const area = node.getBoundingClientRect().top;
      const tops = [...node.children].map((c) => c.getBoundingClientRect().top - area + node.scrollTop - 8);
      if (tops.length === 0) return;
      let here = 0;
      tops.forEach((t, i) => {
        if (t <= node.scrollTop + 20) here = i;
      });
      const to = delta > 0 ? Math.min(tops.length - 1, here + 1) : node.scrollTop > tops[here] + 20 ? here : Math.max(0, here - 1);
      node.scrollTo({ top: Math.max(0, tops[to]), behavior: 'smooth' });
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, []);
  const count = (f: Filter) => pages.filter((p) => inFilter(p.kind, f)).length;
  const everything = pages.filter((p) => p.kind !== 'invoice');
  const list = order ? (order === 'up' ? [...everything].reverse() : everything) : pages.filter((p) => inFilter(p.kind, filter));
  // A chip in the page strip was clicked: show the page (switching to All if this view hides it) and scroll to it.
  useEffect(() => {
    if (!jump) return;
    const page = pages.find((p) => p.key === jump.key);
    if (page && !inFilter(page.kind, filter)) setFilter('all');
    setTarget(jump);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.n]);
  useEffect(() => {
    const node = box.current;
    if (!target || !node || space === 0) return;
    const el = [...node.children].find((c) => (c as HTMLElement).dataset.page === target.key) as HTMLElement | undefined;
    if (!el) return;
    const offset = (e: HTMLElement) => e.getBoundingClientRect().top - node.getBoundingClientRect().top + node.scrollTop;
    node.scrollTo({ top: offset(el) - 8, behavior: 'smooth' });
    const kinds = target.kinds;
    if (!kinds) return;
    // The marks are drawn once the page is: wait for the first one of this kind, centre it and flash it.
    let tries = 0;
    const timer = window.setInterval(() => {
      tries += 1;
      const all = [...el.querySelectorAll(kinds.map((k) => `[data-mark="${k}"]`).join(','))] as HTMLElement[];
      const want = target.text?.toLowerCase().replace(/\s+/g, '');
      const mark = (want && all.find((m) => (m.textContent ?? '').toLowerCase().replace(/\s+/g, '').includes(want))) || all[0] || null;
      if (mark) {
        window.clearInterval(timer);
        node.scrollTo({ top: Math.max(0, offset(mark) - node.clientHeight / 3), behavior: 'smooth' });
        mark.animate([{ outline: '3px solid rgba(250,204,21,0.9)' }, { outline: '3px solid rgba(250,204,21,0)' }], { duration: 1400 });
      } else if (tries > 25) window.clearInterval(timer);
    }, 120);
    return () => window.clearInterval(timer);
  }, [target, filter, space]);
  const width = Math.max(100, Math.round(((space - 16) * zoom) / 100));
  const tool = 'flex h-6 w-6 items-center justify-center rounded text-sm text-muted hover:bg-accent/10 hover:text-ink';
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-border bg-surface px-2 py-1" title="Hold Alt and scroll to jump page by page">
        <div className="flex rounded-md border border-border p-0.5">
          {order ? (
            <span className="px-1.5 py-0.5 text-[11px] font-semibold text-ink">{order === 'down' ? 'All pages · first page on top' : 'All pages · last page on top'} <span className="tabular-nums text-muted">{everything.length}</span></span>
          ) : FILTERS.map(([f, name]) => (
            <button key={f} type="button" onClick={() => setFilter(f)} className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] ${filter === f ? 'bg-accent font-semibold text-white' : 'text-muted hover:text-ink'}`}>
              {name} <span className="tabular-nums opacity-70">{count(f)}</span>
            </button>
          ))}
        </div>
        <div className="ml-auto flex shrink-0 items-center">
          <button type="button" className={tool} onClick={() => setRotation((r) => (r + 270) % 360)} title="Turn left">↺</button>
          <button type="button" className={tool} onClick={() => setRotation((r) => (r + 90) % 360)} title="Turn right">↻</button>
          <button type="button" className={tool} onClick={() => setZoom((z) => Math.max(50, z - 25))} title="Zoom out">−</button>
          <span className="w-9 text-center text-[11px] tabular-nums text-muted">{zoom}%</span>
          <button type="button" className={tool} onClick={() => setZoom((z) => Math.min(400, z + 25))} title="Zoom in">+</button>
        </div>
      </div>
      <div ref={box} className="min-h-0 flex-1 overflow-auto p-2" style={{ background: 'rgba(100,116,139,0.16)' }}>
        {list.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted">No pages here.<br />Pick another view above.</p>
        ) : (
          space > 0 && list.map((p) => {
            const doc = docs.get(p.file);
            const moves: [string, () => void][] | undefined =
              p.kind === 'invoice' ? undefined : p.kind === 'rc' ? [['This is a BOL', () => onMove(p.key, 'bol')]] : p.kind === 'bol' ? [['This is the Rate con', () => onMove(p.key, 'rc')]] : [['This is a BOL', () => onMove(p.key, 'bol')], ['This is the Rate con', () => onMove(p.key, 'rc')]];
            return doc ? (
              <PageView key={p.key} doc={doc} number={p.page} width={width} rotation={rotation} auto={p.turn} terms={p.kind === 'invoice' ? NO_TERMS : terms} shown={shown} segments={segments.get(p.key)} pageId={p.key} moves={moves} />
            ) : null;
          })
        )}
      </div>
    </div>
  );
}

/** One chip per page of the packet (RC 1, BOL 1, ? 3, Scan 4): click to jump to that page, so nothing has to be scrolled to or filtered away. */
function PageStrip({ pages, onJump, onMove, onSwap, bothWays, onBothWays, marksOpen, onMarks, notice, onPopOut }: { pages: ReviewPage[]; onJump: (page: ReviewPage) => void; onMove: (key: string, to: PageKind) => void; onSwap: () => void; bothWays: boolean; onBothWays: () => void; marksOpen: boolean; onMarks: () => void; notice: string; onPopOut?: () => void }) {
  const seen: Record<string, number> = {};
  const chips = pages.map((p) => {
    const name = p.kind === 'invoice' ? 'Inv' : p.kind === 'rc' ? 'RC' : p.kind === 'bol' ? 'BOL' : p.scan ? 'Scan' : '?';
    seen[name] = (seen[name] ?? 0) + 1;
    return { page: p, name, text: `${name} ${seen[name]}` };
  });
  const tone = (name: string) =>
    name === 'BOL' || name === 'RC' ? 'border-muted text-ink' : name === 'Inv' ? 'border-border text-muted' : 'border-dashed border-muted text-muted';
  const noBol = !pages.some((p) => p.kind === 'bol');
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border bg-surface px-2 py-0.5" title="Click a page to jump straight to it">
      <span className="text-[10px] font-medium uppercase tracking-widest text-label">Pages</span>
      {chips.map(({ page, name, text }) => (
        <span key={page.key} className={`flex items-center overflow-hidden rounded-md border ${tone(name)}`}>
          <button type="button" onClick={() => onJump(page)} title={`${page.file} · page ${page.page}${page.turn ? ' · turned upright automatically' : ''}`} className="px-1.5 py-px text-[11px] font-medium hover:bg-accent/10">
            {text}{page.turn ? ' ↻' : ''}
          </button>
          {/* Wrongly sorted? Say what the page is. */}
          <select aria-label={`What ${text} is`} title="Wrong? Say what this page is" value={page.kind} onChange={(e) => { onMove(page.key, e.target.value as PageKind); e.target.blur(); }} className="w-4 cursor-pointer border-l border-border bg-transparent text-[11px] text-muted outline-none">
            <option value="rc">Rate con</option>
            <option value="bol">BOL</option>
            <option value="invoice">Invoice</option>
            <option value="other">Not sure</option>
          </select>
        </span>
      ))}
      <button type="button" onClick={onSwap} className="ml-1 rounded border border-border px-1.5 py-px text-[11px] text-muted hover:text-ink" title="Swap the left and right sides">⇄ Swap</button>
      <button type="button" aria-pressed={bothWays} onClick={onBothWays} className={`rounded border px-1.5 py-px text-[11px] ${bothWays ? 'border-accent bg-accent/10 font-semibold text-accent' : 'border-border text-muted hover:text-ink'}`} title="Show every page except the invoice on both sides: the left from the first page down, the right from the last page up, so scrolling down on the right reaches the first page of the left">⇅ Both ways</button>
      <span className="text-[10px] text-muted">Point at a page and press R (rate con) or D (BOL)</span>
      {noBol && <span className="ml-1 text-[11px] text-muted">No BOL recognised: check ? and Scan</span>}
      {notice && <span className="ml-1 text-[11px] text-ink">{notice}</span>}
      {onPopOut && (
        <button type="button" onClick={onPopOut} className="ml-auto rounded border border-accent px-1.5 py-px text-[11px] font-semibold text-accent hover:bg-accent/10" title="Open the paperwork in its own window, to drag to another screen">
          Pop out ⧉
        </button>
      )}
      <button type="button" onClick={onMarks} className={`${onPopOut ? '' : 'ml-auto '}rounded border border-border px-1.5 py-px text-[11px] text-muted hover:text-ink`} title="Show or hide the colour key for the marks on the pages">
        Marks {marksOpen ? '▴' : '▾'}
      </button>
    </div>
  );
}

/** One check as a pill: what matches is shown once, a mismatch shows both sides. */
function ComparePill({ title, state, system, rateCon, hint, onFocus }: { title: string; state: Check['state']; system: string; rateCon: string; hint: string; onFocus: () => void }) {
  const tone = state === 'bad' ? 'border-red bg-red/10' : state === 'ok' ? 'border-green/50 bg-green/5' : 'border-border';
  return (
    <button type="button" onClick={onFocus} className={`flex min-w-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs hover:border-accent ${tone}`} title={`${title}\nSystem: ${system || 'none'}\nRC: ${rateCon || 'not read'}\nPress ${hint} (or click) to jump to it on the pages`}>
      <span className={`font-bold ${state === 'bad' ? 'text-red' : state === 'ok' ? 'text-green' : 'text-muted'}`}>{state === 'ok' ? '✓' : state === 'bad' ? '✗' : '?'}</span>
      <span className="shrink-0 text-muted">{title}</span>
      {state === 'bad' ? (
        <span className="min-w-0 truncate font-semibold text-ink">{system || 'none'} <span className="text-red">≠ {rateCon || 'not read'}</span></span>
      ) : (
        <span className="min-w-0 truncate font-semibold text-ink">{state === 'ok' ? rateCon || system : system || rateCon || 'not read'}</span>
      )}
      <kbd className="shrink-0 rounded border border-border px-1 text-[10px] text-muted">{hint}</kbd>
    </button>
  );
}

function BrokerDomains({ name, facts, system, asked, onRateCon, checks, onFocus }: { name: string; facts: BrokerFact[]; system: SystemDomains | undefined; /** FactorSoft has answered about this broker since the window opened. */ asked: boolean; onRateCon: string[]; checks: Loaded['checks'] | undefined; onFocus: (kind: MarkKind) => void }) {
  const key = brokerKey(name);
  const confirmed = facts.filter((f) => f.brokerKey === key && f.kind === 'domain' && f.status === 'confirmed').map((f) => f.value.toLowerCase());
  const portal = (system?.domains ?? []).map((d) => d.toLowerCase());
  const list = [...new Set([...confirmed, ...portal])];
  const rcDomains = [...new Set(onRateCon.map((d) => d.toLowerCase()))];
  const domainState: Check['state'] = list.length === 0 || rcDomains.length === 0 ? 'unknown' : rcDomains.some((d) => list.includes(d)) ? 'ok' : 'bad';
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-surface px-3 py-1.5">
      <ComparePill title="Load #" hint="1" onFocus={() => onFocus('load')} state={checks?.load.state ?? 'unknown'} system={checks?.load.system ?? ''} rateCon={checks?.load.rateCon ?? ''} />
      <ComparePill title="Rate" hint="2" onFocus={() => onFocus('amount')} state={checks?.rate.state ?? 'unknown'} system={(checks?.rate.system ?? '').replace('billed ', '')} rateCon={checks?.rate.rateCon ?? ''} />
      <ComparePill title="Carrier" hint="3" onFocus={() => onFocus('carrier')} state={checks?.carrier.state ?? 'unknown'} system={checks?.carrier.system ?? ''} rateCon={checks?.carrier.rateCon ?? ''} />
      <ComparePill title="Domain" hint="4" onFocus={() => onFocus('domain')} state={domainState} system={list.join(', ') || (asked ? 'none in FactorSoft' : '')} rateCon={rcDomains.join(', ')} />
    </div>
  );
}

/** Where a broker's rate verifications go, read from its FactorSoft record. */
function rvPlan(record: FactorsoftBroker | undefined, loads: RvLoad[], stored?: string) {
  const noted = record ? rvRouting([record.address, ...record.phones, record.notes, record.warning, record.credit?.note ?? '']) : null;
  // What the team marked wins over what the notes say.
  const routing = noted ? { ...noted, web: effectiveWeb(stored, noted.web) } : null;
  /** The address named for rate verification, else the broker's own address(es) listed before the archive one. */
  const to = !routing || routing.web ? [] : routing.email ? [routing.email] : record ? defaultRvEmails(record.emails) : [];
  return { routing, to, named: !!routing?.email, groups: routing && to.length ? rvGroups(routing, loads) : [] };
}

/** The rate verification buttons in the top bar: an email per load (or one for all), the table of loads copied to paste into it. */
function RateVerification({ record, loads, accountId, invoiceNo, customer }: { record: FactorsoftBroker | undefined; loads: RvLoad[]; accountId: number; invoiceNo: string; customer: string }) {
  const marks = useWebServices();
  const { routing, to, groups } = rvPlan(record, loads, marks[invoiceKeyOf(customer)]);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  /** With one email per load, how many of them have been opened in turn. */
  const [step, setStep] = useState(0);
  useEffect(() => setNote(null), [invoiceNo]);
  if (!routing || routing.web || !groups.length) return null;
  const draft = async (group: RvLoad[]) => {
    // Every load must carry its load number.
    const g = await withLoadNumbers(accountId, group);
    const none = g.filter((l) => !l.load).map((l) => l.invoiceNo);
    if (none.length) {
      setNote({ text: `No load number for Inv# ${none.join(', ')}`, bad: true });
      return false;
    }
    try {
      await copyRich(`<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt">${rvBodyHtml(g)}</div>`, rvBodyText(g));
    } catch {
      window.alert('Could not copy the email. Allow clipboard access and try again.');
      return false;
    }
    setNote({ text: 'Copied: paste it into the email', bad: false });
    // No CC: this one goes to the broker alone.
    window.location.href = mailtoLink(to, rvSubject(g));
    return true;
  };
  const mine = groups.find((g) => g.some((l) => l.invoiceNo === invoiceNo)) ?? groups[0];
  const cls = 'h-7 shrink-0 rounded-md border px-2.5 text-xs';
  return (
    <>
      {note && <span className={`shrink-0 text-[11px] ${note.bad ? 'text-red' : 'text-green'}`}>{note.text}</span>}
      <button type="button" onClick={() => void draft(mine)} className={`${cls} border-border text-ink hover:border-accent`} title={`Copy ${mine.length === 1 ? 'this load' : `these ${mine.length} loads`} as a table and open an email to ${to.join(', ')} to paste it into.`}>
        ✉ Verify rate{mine.length > 1 ? `s (${mine.length})` : ''}
      </button>
      {groups.length > 1 && (
        <button type="button" onClick={() => void draft(groups[step % groups.length]).then((ok) => ok && setStep((n) => n + 1))} className={`${cls} border-accent font-semibold text-accent`} title="This broker wants one load per email: each press opens the next one. Paste and send it before pressing again.">
          Verify next ({(step % groups.length) + 1}/{groups.length})
        </button>
      )}
    </>
  );
}

/** The broker's domains in the system next to the one the rate con shows, then everything FactorSoft holds for it, and how it wants rate verifications. */
function BrokerInfo({ name, facts, system, onRateCon, record, loads }: { name: string; facts: BrokerFact[]; system: SystemDomains | undefined; onRateCon: string[]; record: FactorsoftBroker | undefined; loads: RvLoad[] }) {
  const key = brokerKey(name);
  const confirmed = facts.filter((f) => f.brokerKey === key && f.kind === 'domain' && f.status === 'confirmed').map((f) => f.value.toLowerCase());
  const inSystem = [...new Set([...confirmed, ...(system?.domains ?? []).map((d) => d.toLowerCase())])];
  const rc = [...new Set(onRateCon.map((d) => d.toLowerCase()))];
  const group = 'mb-0.5 text-[10px] font-medium uppercase tracking-widest text-label';
  const marks = useWebServices();
  const { routing, to, named } = rvPlan(record, loads, marks[invoiceKeyOf(name)]);
  const line = (label: string, value: React.ReactNode) => (
    <div className="flex gap-2">
      <span className="w-14 shrink-0 text-muted">{label}</span>
      <span className="min-w-0 flex-1 break-words text-ink">{value}</span>
    </div>
  );
  return (
    <div className="p-3 text-xs">
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-ink" title={name}>{name}</span>
        {routing?.web && (
          <span className="shrink-0 rounded-full border border-accent/50 bg-accent/10 px-2 py-px text-[10px] font-semibold text-accent" title="This broker verifies rates on a web page, not by email">
            Available on web{routing.web !== 'web' ? ` · ${routing.web}` : ''}
          </span>
        )}
      </div>
      {record && (record.credit?.noBuy || record.warning) && (
        <div className="mb-1.5 space-y-1">
          {record.credit?.noBuy && <div className="rounded bg-red px-2 py-1 text-xs font-bold uppercase text-white">No buy · {record.credit.noBuy}</div>}
          {record.warning && (
            <div className="rounded border border-yellow bg-yellow/15 px-2 py-1 text-xs font-semibold text-yellow">
              <span className="mr-1 uppercase">Warning</span>
              <span className="whitespace-pre-wrap break-words">{record.warning}</span>
            </div>
          )}
        </div>
      )}
      <div className="mb-1.5">
        <div className={group}>System</div>
        {inSystem.length ? (
          <div className="flex flex-wrap gap-1">
            {inSystem.map((d) => (
              <span key={d} className={`rounded border px-1.5 py-px ${rc.includes(d) ? 'border-green text-green' : 'border-border text-ink'}`}>{d}</span>
            ))}
          </div>
        ) : (
          <div className="text-muted">None saved yet</div>
        )}
      </div>
      <div className="mb-1.5">
        <div className={group}>RC</div>
        {rc.length ? (
          <div className="flex flex-wrap gap-1">
            {rc.map((d) => (
              <span key={d} className={`rounded border px-1.5 py-px ${inSystem.includes(d) ? 'border-green text-green' : 'border-red text-red'}`} title={inSystem.includes(d) ? 'In the system' : 'Not in the system'}>
                {inSystem.includes(d) ? '✓ ' : '✗ '}{d}
              </span>
            ))}
          </div>
        ) : (
          <div className="text-muted">No email domain on the rate con</div>
        )}
      </div>

      <div className="mb-1.5 border-t border-border pt-1.5">
        <div className={group}>FactorSoft</div>
        {record ? (
          <div className="space-y-0.5">
            {line('Address', [record.address, [record.city, record.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ') || '–')}
            {line('Phone', record.phones.length ? record.phones.map(formatPhone).join(' · ') : '–')}
            {line('Email', brokerAddresses(record.emails).join(' · ') || '–')}
            {line('MC / DOT', [record.mc, record.dot].filter(Boolean).join(' / ') || '–')}
            {line('Limit', record.creditLimit ? `$${Math.round(record.creditLimit).toLocaleString('en-US')}` : '–')}
            {record.credit && line('Credit', [record.credit.rating && `Rating ${record.credit.rating}`, record.credit.score != null && `Score ${record.credit.score}`, record.credit.dbRate && `D&B ${record.credit.dbRate}`, record.credit.paydex != null && `Paydex ${record.credit.paydex}`].filter(Boolean).join(' · ') || '–')}
            {record.notes.trim() && line('Notes', <span className="whitespace-pre-wrap">{record.notes.trim()}</span>)}
            <div className="text-[10px] text-muted">Read {record.fetchedAt ? new Date(record.fetchedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'from the search only'}</div>
          </div>
        ) : (
          <div className="text-muted">Not read from FactorSoft yet</div>
        )}
      </div>

      {routing && (
        <div className="border-t border-border pt-1.5">
          <div className={group}>Rate verification</div>
          {routing.web ? (
            <div className="text-muted">Done on the web{routing.web !== 'web' ? ` (${routing.web})` : ''}, not by email.</div>
          ) : to.length ? (
            <div className="space-y-1">
              <div className="text-ink">
                Email <span className="font-mono">{to.join(', ')}</span>
                {named ? '' : <span className="text-muted"> · the broker's email on file (none named for rate verification)</span>}
                {routing.onePerLoad ? ' · one load per email' : ''}
              </div>
              <div className="text-muted">Use Verify rate in the top bar.</div>
            </div>
          ) : (
            <div className="text-muted">No rate verification address on file.</div>
          )}
        </div>
      )}
    </div>
  );
}

/** BOL pages sent to the AI in one question. */
const PAGES_A_GROUP = 6;
const MOVES_KEY = 'opsdesk.pageMoves';
const BROKER_KEY = 'opsdesk.reviewBroker';
/** Pages people re-sorted on this computer, by invoice and page. */
function savedMoves(): Map<string, PageKind> {
  try {
    return new Map(JSON.parse(window.localStorage.getItem(MOVES_KEY) ?? '[]') as [string, PageKind][]);
  } catch {
    return new Map();
  }
}
const keep = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Without storage it is simply not remembered.
  }
};

function ReviewWindow({ account, batch, userEmail, rules, facts, invoiceLengths, onClose, standalone }: { /** Fills its own browser window instead of floating over the page. */ standalone?: boolean; account: PortalAccount; batch: DayBatch; userEmail: string; rules: RuleBook; facts: BrokerFact[]; invoiceLengths: Record<string, number>; onClose: () => void }) {
  const pop = usePopOutWindow();
  const [popBlocked, setPopBlocked] = useState(false);
  const [sort, setSort] = useState<{ by: SortBy; desc: boolean }>({ by: 'debtor', desc: false });
  const rows = useMemo(() => sortInvoices(batch.invoices, sort.by, sort.desc), [batch.invoices, sort]);
  const [current, setCurrent] = useState(() => sortInvoices(batch.invoices, 'debtor', false)[0]?.invoice_key);
  const index = Math.max(0, rows.findIndex((r) => r.invoice_key === current));
  // What people decided about each invoice (good, or on hold with a note), shared through Supabase.
  const [reviews, setReviews] = useState<Map<number, InvoiceReview>>(new Map());
  const [others, setOthers] = useState<BatchClaim | null>(null);
  const [saveError, setSaveError] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  const [emailed, setEmailed] = useState(false);
  const pending = useRef(new Map<number, number>());
  const reviewed = useMemo(() => new Set(reviews.keys()), [reviews]);
  const [shown, setShown] = useState<Set<MarkKind>>(new Set((Object.keys(MARKS) as MarkKind[]).filter((k) => k !== 'broker' && k !== 'invoice')));
  const invoice = rows[index];
  // What is saved about this batch's brokers, read again from FactorSoft when it is a day old.
  const { system, records, creditUnread } = useBatchBrokers(batch.invoices.map((i) => i.customer));
  const standing = useBatchStanding(account.id, account.client_id, batch.invoices);
  /** Brokers whose rate verification is done on a web page, marked in the list. */
  const webMarks = useWebServices();
  /** The tag for a broker that works on a website ("WEB" or "WEB-Triumph"), from what the team marked, else the FactorSoft notes. */
  const webTagOf = (customer: string): string | null => {
    const service = effectiveWeb(webMarks[invoiceKeyOf(customer)], autoWeb(records[brokerKey(customer)]));
    return service ? webTag(service) : null;
  };

  // Invoices are prepared ahead: the current one and the next 5 are downloaded, read, scanned and checked in the background.
  type Slot = { state: 'loading' } | { state: 'ready'; loaded: Loaded } | { state: 'error'; message: string };
  const store = useRef(new Map<number, Slot>());
  // Load numbers the system gave once an invoice was prepared (the list entry often has none).
  const portalLoads: Record<number, string> = {};
  for (const [key, slot] of store.current) if (slot.state === 'ready' && slot.loaded.base.portalLoad.trim()) portalLoads[key] = slot.loaded.base.portalLoad.trim();
  const web = useBatchWebLookups(batch.invoices, portalLoads);
  const [, redraw] = useState(0);
  const closed = useRef(false);
  const wanted = useRef(new Set<number>());
  const currentKey = useRef(invoice.invoice_key);
  const ocrQueue = useRef<number[]>([]);
  const ocrBusy = useRef(false);
  const latest = useRef({ account, rules, invoiceLengths, rows });
  latest.current = { account, rules, invoiceLengths, rows };
  const refresh = () => redraw((n) => n + 1);
  const letGo = (l: Loaded) => {
    for (const d of l.docs.values()) void d.destroy();
  };

  const pump = async () => {
    if (ocrBusy.current) return;
    ocrBusy.current = true;
    try {
      while (!closed.current && ocrQueue.current.length) {
        // What is on screen is read first.
        const at = ocrQueue.current.indexOf(currentKey.current);
        const key = at >= 0 ? ocrQueue.current.splice(at, 1)[0] : ocrQueue.current.shift()!;
        const slot = store.current.get(key);
        const inv = latest.current.rows.find((r) => r.invoice_key === key);
        if (slot?.state !== 'ready' || slot.loaded.scanning === 0 || !inv) continue;
        const same = () => store.current.get(key) === slot;
        try {
          // A background invoice steps aside when the one on screen is waiting for its turn.
          const again = await readScans(slot.loaded, latest.current.account, inv, latest.current.rules, latest.current.invoiceLengths, () => !closed.current && same() && (key === currentKey.current || !ocrQueue.current.includes(currentKey.current)));
          if (again && same()) {
            store.current.set(key, { state: 'ready', loaded: again });
            refresh();
          } else if (!again && !closed.current && same()) ocrQueue.current.push(key);
        } catch {
          if (same()) {
            store.current.set(key, { state: 'ready', loaded: { ...slot.loaded, scanning: 0, note: 'The scanned pages could not be read.' } });
            refresh();
          }
        }
      }
    } finally {
      ocrBusy.current = false;
    }
  };

  const ensure = (inv: DayInvoice): Promise<void> => {
    const key = inv.invoice_key;
    if (store.current.has(key)) return Promise.resolve();
    store.current.set(key, { state: 'loading' });
    refresh();
    const mode = drawLettersItself;
    return loadInvoice(latest.current.account, inv, latest.current.rules, latest.current.invoiceLengths)
      .then((result) => {
        if (closed.current || mode !== drawLettersItself || !wanted.current.has(key)) {
          letGo(result);
          store.current.delete(key);
          return;
        }
        store.current.set(key, { state: 'ready', loaded: result });
        refresh();
        if (result.scanning > 0) {
          ocrQueue.current.push(key);
          void pump();
        }
      })
      .catch((err) => {
        if (closed.current) return;
        store.current.set(key, { state: 'error', message: err instanceof Error ? err.message : 'Could not get the documents' });
        refresh();
      });
  };

  useEffect(() => {
    closed.current = false;
    const map = store.current;
    return () => {
      closed.current = true;
      drawLettersItself = false;
      void stopOcr();
      for (const slot of map.values()) if (slot.state === 'ready') letGo(slot.loaded);
      map.clear();
    };
  }, []);

  const popped = !!pop.container;
  useEffect(() => {
    currentKey.current = invoice.invoice_key;
    if (drawLettersItself !== popped) {
      // The documents are opened again the other way: with the pop-out they are drawn without fonts, without it with them.
      drawLettersItself = popped;
      for (const slot of store.current.values()) if (slot.state === 'ready') letGo(slot.loaded);
      store.current.clear();
      ocrQueue.current = [];
    }
    const keep = new Set(rows.slice(Math.max(0, index - 2), index + AHEAD + 1).map((r) => r.invoice_key));
    wanted.current = keep;
    for (const [key, slot] of store.current) {
      if (keep.has(key)) continue;
      if (slot.state === 'ready') letGo(slot.loaded);
      store.current.delete(key);
    }
    let alive = true;
    // The one on screen first, then the next ones, two at a time (each costs a portal download).
    void ensure(invoice);
    const upcoming = rows.slice(index + 1, index + 1 + AHEAD);
    let taken = 0;
    const runner = async () => {
      while (alive && !closed.current && taken < upcoming.length) await ensure(upcoming[taken++]);
    };
    void runner();
    void runner();
    void pump();
    return () => {
      alive = false;
    };
    // ensure and pump read the latest values from refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoice.invoice_key, rows, popped]);

  const slot = store.current.get(invoice.invoice_key);
  const loaded = slot?.state === 'ready' ? slot.loaded : null;
  const error = slot?.state === 'error' ? slot.message : null;

  const go = useCallback((to: number) => setCurrent(rows[Math.min(rows.length - 1, Math.max(0, to))].invoice_key), [rows]);
  const toggle = (kind: MarkKind) =>
    setShown((s) => {
      const next = new Set(s);
      if (!next.delete(kind)) next.add(kind);
      return next;
    });
  // Load what is saved, keep it fresh for other people's changes, and say who is working on this batch.
  useEffect(() => {
    let alive = true;
    const pull = async () => {
      try {
        const [saved, claims] = await Promise.all([loadReviews(account.id, [batch.trans_key]), loadClaims(account.id, [batch.trans_key])]);
        if (!alive) return;
        setReviews((mine) => {
          const next = new Map(saved);
          // An invoice being typed into keeps what is on screen until its save has gone out.
          for (const key of pending.current.keys()) if (mine.has(key)) next.set(key, mine.get(key)!);
          return next;
        });
        const claim = claims.get(batch.trans_key);
        setOthers(claim && claim.email && claim.email !== userEmail.toLowerCase() && claimIsActive(claim.at) ? claim : null);
      } catch (err) {
        if (alive) setSaveError(err instanceof Error ? err.message : 'Could not load holds and notes');
      }
    };
    const claim = () => void touchClaim(account.id, batch.trans_key).catch(() => {});
    void pull();
    claim();
    const reads = window.setInterval(() => void pull(), 10000);
    const beats = window.setInterval(claim, 60000);
    if (account.client_id != null) void loadClientEmail(account.client_id).then((e) => alive && setClientEmail(e)).catch(() => {});
    return () => {
      alive = false;
      window.clearInterval(reads);
      window.clearInterval(beats);
    };
  }, [account.id, account.client_id, batch.trans_key, userEmail]);

  const decide = (invoiceKey: number, status: ReviewStatus, note: string, delay = 0) => {
    setReviews((m) => new Map(m).set(invoiceKey, { invoiceKey, transKey: batch.trans_key, status, note, by: userEmail.toLowerCase(), at: new Date().toISOString() }));
    window.clearTimeout(pending.current.get(invoiceKey));
    const send = () => {
      pending.current.delete(invoiceKey);
      setSaveError('');
      saveReview({ accountId: account.id, transKey: batch.trans_key, invoiceKey, status, note }).catch((err) => setSaveError(err instanceof Error ? err.message : 'Could not save'));
    };
    if (delay) pending.current.set(invoiceKey, window.setTimeout(send, delay));
    else {
      pending.current.set(invoiceKey, 0);
      send();
    }
  };
  const mine = reviews.get(invoice.invoice_key);
  /** Approve and go on. An invoice on hold stays on hold: Enter only moves past it. */
  const markDone = () => {
    if (!loaded && !error) {
      setNotice('The documents are still loading');
      return;
    }
    decide(invoice.invoice_key, mine?.status === 'hold' ? 'hold' : 'good', mine?.note ?? '');
    if (index < rows.length - 1) go(index + 1);
    else setNotice('That was the last invoice');
  };
  const toggleHold = () => decide(invoice.invoice_key, mine?.status === 'hold' ? 'good' : 'hold', mine?.note ?? '');
  // The left / right arrows go to the previous / next invoice. Letters are left alone so nothing moves by accident.
  const [brokerOpen, setBrokerOpen] = useState(() => window.localStorage.getItem(BROKER_KEY) === '1');
  const toggleBroker = () =>
    setBrokerOpen((o) => {
      keep(BROKER_KEY, o ? '0' : '1');
      return !o;
    });
  // AI check against the policies: asked for by hand, kept per invoice while the window is open. It only advises.
  type Checked = { state: 'busy' } | { state: 'error'; message: string; cost?: number } | { state: 'done'; /** When it was run. */ at: number; /** Estimated dollars; undefined when a model used has no known price. */ cost?: number; results: PolicyResult[]; pages: ReviewPage[]; model: string; reader: string; rateCon: RateConRead | null; log: LogStep[] };
  const [checks, setChecks] = useState<Map<number, Checked>>(new Map());
  const [aiOpen, setAiOpen] = useState(false);
  const checked = checks.get(invoice.invoice_key);
  // The pickups and deliveries the AI read are highlighted on the pages beside what the reader found.
  const aiRead = checked?.state === 'done' ? checked.rateCon : null;
  const terms = useMemo(() => {
    const places = [...(aiRead?.pickups ?? []), ...(aiRead?.deliveries ?? [])].map((place) => place.split(/[,·]/)[0].trim()).filter((city) => city.length >= 3);
    // What the policies asked for comes first, so it wins where it overlaps the usual marks.
    const asked = (checked?.state === 'done' ? checked.results : []).flatMap((r) => r.found).filter((f) => f.text.length >= 3);
    return [...asked.map((f) => ({ kind: 'policy' as const, text: f.text })), ...(loaded?.terms ?? NO_TERMS), ...places.map((text) => ({ kind: 'stop' as const, text }))];
  }, [loaded?.terms, aiRead, checked]);
  /** The same, for work that goes on across renders. */
  const checksNow = useRef(checks);
  checksNow.current = checks;
  /** Invoices whose pages the AI has sorted (with what that cost), and the ones it is sorting now. */
  const [sorted, setSorted] = useState<Map<number, SavedSort>>(new Map());
  const [sorting, setSorting] = useState<Set<number>>(new Set());
  const [spend, setSpend] = useState<Spend | null>(null);
  useEffect(() => {
    let alive = true;
    void readCache<Spend>(spendName(account.id, batch.trans_key)).then((entry) => alive && entry && setSpend((now) => now ?? entry.value));
    return () => {
      alive = false;
    };
  }, [account.id, batch.trans_key]);
  /** Count what was asked on one invoice towards the batch. Nothing asked, nothing counted. */
  const count = (job: 'sort' | 'check', log: LogStep[]) => {
    if (log.length) void addSpend(spendName(account.id, batch.trans_key), job, costOfSteps(log)).then(setSpend);
  };
  /** Draw an invoice's pages and stamp what each one is. What a person re-sorted by hand stays as they put it. */
  const stampInvoice = async (inv: DayInvoice, pages: ReviewPage[], log: LogStep[], smallOnly = false) => {
    const key = inv.invoice_key;
    const moves = movesNow.current;
    const drawn: { page: ReviewPage; image: string }[] = [];
    for (const page of pages.filter((p) => p.kind !== 'invoice')) {
      const [image] = await drawBolPages(account.id, { invoiceKey: key, invoiceNo: inv.invoice_no }, [page]);
      if (image) drawn.push({ page, image });
    }
    let reader = '';
    const notes: string[] = [];
    const stamped = new Map<string, PageKind>();
    for (let i = 0; i < drawn.length; i += PAGES_A_GROUP) {
      const group = drawn.slice(i, i + PAGES_A_GROUP);
      const start = Date.now();
      const answer = await stampPages(group.map((d) => d.image), smallOnly);
      reader = answer.model;
      log.push({ title: `Sorting pages ${i + 1} to ${i + group.length}`, model: answer.model, seconds: Math.round((Date.now() - start) / 100) / 10, input: answer.input, output: answer.output, pages: group.map((d, n) => ({ name: `${d.page.file} p${d.page.page}`, label: `stamped ${answer.stamps[n].kind}`, image: d.image })), told: 'Say what each picture is and copy the clear text on it.', answered: answer.raw });
      answer.stamps.forEach((stamp, n) => {
        const { page } = group[n];
        if ((stamp.kind === 'rc' || stamp.kind === 'bol') && !moves.has(`${key}|${page.key}`)) stamped.set(page.key, stamp.kind);
        if (stamp.notes) notes.push(`${page.file} p${page.page}: ${stamp.notes}`);
      });
    }
    setStamps((m) => new Map([...m, ...[...stamped].map(([page, kind]) => [`${key}|${page}`, kind] as const)]));
    return { drawn, stamped, notes, reader };
  };
  /** Only separate the rate con from the BOLs: no policies are checked and nothing is put on hold. */
  const sortInvoice = async (inv: DayInvoice, loaded: Loaded): Promise<SavedSort> => {
    const log: LogStep[] = [];
    const moves = movesNow.current;
    const { stamped, drawn } = await stampInvoice(inv, loaded.pages.map((p) => ({ ...p, kind: moves.get(`${inv.invoice_key}|${p.key}`) ?? p.kind })), log, true).finally(() => count('sort', log));
    // Not saved as sorted, so a later run tries it again.
    if (!drawn.length && loaded.pages.some((p) => p.kind !== 'invoice')) throw new Error('The pages could not be drawn');
    const result: SavedSort = { at: Date.now(), cost: costOfSteps(log), model: log[0]?.model, stamps: [...stamped] };
    void writeCache(sortName(account.id, inv.invoice_key), result);
    setSorted((m) => new Map(m).set(inv.invoice_key, result));
    return result;
  };
  /** Check one invoice against the policies. `pictures`: keep the page pictures for the log. */
  const checkInvoice = async (inv: DayInvoice, loaded: Loaded, pictures: boolean): Promise<Checked> => {
    const key = inv.invoice_key;
    const put = (value: Checked) => {
      setChecks((m) => new Map(m).set(key, value));
      return value;
    };
    const moves = movesNow.current;
    const pages = loaded.pages.map((p) => ({ ...p, kind: moves.get(`${key}|${p.key}`) ?? p.kind }));
    put({ state: 'busy' });
    // Kept outside, so a check that fails half way still says what it spent.
    const log: LogStep[] = [];
    const spent = () => costOfSteps(log);
    try {
      const rules = checkItems(policiesFor(await loadPolicies(), account.label));
      if (rules.length === 0) throw new Error('No policy applies to this carrier. Add one on the AI policies tab.');
      // 1. The cheap model stamps every page.
      const { drawn, stamped, notes, reader } = await stampInvoice(inv, pages, log);
      const nameOf = (p: ReviewPage) => `${p.file} p${p.page}`;
      const since = (start: number) => Math.round((Date.now() - start) / 100) / 10;
      const sorted = drawn.map((d) => ({ ...d, page: { ...d.page, kind: stamped.get(d.page.key) ?? d.page.kind } }));
      const labelled = (kinds: PageKind[]) => sorted.filter((d) => kinds.includes(d.page.kind)).map((d) => ({ ...d, kind: d.page.kind === 'rc' ? 'rate confirmation' : d.page.kind === 'bol' ? 'BOL / POD' : 'not sure' }));
      const facts = { carrier: account.label, broker: inv.customer, billedAmount: inv.amount, systemLoadNumber: loaded.base.portalLoad, brokerDomains: system[brokerKey(inv.customer)]?.domains ?? [] };
      // The page each answer points at, counted from 1 over everything sent.
      const shownPages: ReviewPage[] = [];
      const groups: PolicyResult[][] = [];
      let model = '';
      let rateCon: RateConRead | null = null;
      const ask = async (stage: 'rc' | 'bol', asked: Policy[], sent: { page: ReviewPage; kind: string; image: string }[], extra: Record<string, unknown>) => {
        const from = shownPages.length;
        shownPages.push(...sent.map((s) => s.page));
        const told = { ...facts, ...extra };
        const start = Date.now();
        const answer = await checkPolicies(stage, asked, told, sent);
        log.push({ title: stage === 'rc' ? 'Reading the rate con' : 'Checking BOL pages', model: answer.model, seconds: since(start), input: answer.input, output: answer.output, pages: sent.map((s) => ({ name: nameOf(s.page), label: `sent as ${s.kind}`, image: s.image })), told: `Rules:\n${asked.map((p) => `- ${p.rule}`).join('\n') || '- none'}\n\nFacts:\n${JSON.stringify(told, null, 2)}`, answered: answer.raw });
        model = answer.model;
        groups.push(answer.results.map((r) => ({ ...r, picture: r.picture ? from + r.picture : null })));
        return answer;
      };
      const rcRules = rules.filter((r) => r.document === 'rc');
      const paperRules = rules.filter((r) => r.document !== 'rc');
      // 1. The rate con: the AI corrects what was pulled from its text, and judges the rate con rules.
      const rcPages = labelled(['rc']).slice(0, 8);
      if (rcPages.length) rateCon = (await ask('rc', rcRules, rcPages, { programRead: loaded.found.map((f) => `${f.kind}: ${f.text}`), readerNotes: notes.join(' | ').slice(0, 4000) })).rateCon;
      else groups.push(rcRules.map((policy) => ({ policy, status: 'unsure', detail: 'No rate con page was recognised. Point at it and press R, then check again.', picture: null, found: [] })));
      // 2. The delivery papers, a few pages at a time and however many there are, against what step 1 read.
      if (paperRules.length) {
        const papers = labelled(['bol', 'other']);
        if (papers.length === 0) groups.push(paperRules.map((policy) => ({ policy, status: 'unsure', detail: 'No BOL page was found.', picture: null, found: [] })));
        for (let i = 0; i < papers.length; i += PAGES_A_GROUP) await ask('bol', paperRules, papers.slice(i, i + PAGES_A_GROUP), { rateCon });
      }
      const results = mergeResults(groups);
      // The page pictures are large: they are not saved, nor kept for a batch run.
      const bare = log.map((s) => ({ ...s, pages: s.pages.map((p) => ({ ...p, image: '' })) }));
      const result = { state: 'done' as const, at: Date.now(), cost: spent(), results, pages: shownPages, model, reader, rateCon, log: bare };
      void writeCache(checkName(account.id, key), result);
      count('check', log);
      const done = put(pictures ? { ...result, log } : result);
      setShown((s) => new Set([...s, 'stop', 'policy']));
      // A failed rule that says "put on hold" holds the invoice, unless a person has already decided on it.
      const broken = results.filter((r) => r.status === 'fail' && holdsInvoice(r.policy));
      if (broken.length && !decided.current.has(key)) decide(key, 'hold', broken.map((r) => `${r.policy.title}: ${r.detail}`).join('; ').slice(0, 4000));
      return done;
    } catch (err) {
      count('check', log);
      return put({ state: 'error', message: err instanceof Error ? err.message : 'The check could not be run', cost: log.length ? spent() : undefined });
    }
  };
  const runCheck = async () => {
    setAiOpen(true);
    if (!loaded || loaded.scanning > 0 || checked?.state === 'busy') return;
    await checkInvoice(invoice, loaded, true);
  };

  // The whole batch, two invoices at a time. Invoices already checked in this window are not paid for twice.
  const [all, setAll] = useState<{ job: 'check' | 'sort'; done: number; total: number; stopping: boolean } | null>(null);
  const [summary, setSummary] = useState('');
  const stopAll = useRef(false);
  /** Invoices picked with Ctrl+click (Shift+click for a run of them), to check only those. */
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const anchor = useRef<number | null>(null);
  const pick = (at: number, range: boolean) => {
    const from = range ? rows.findIndex((r) => r.invoice_key === (anchor.current ?? invoice.invoice_key)) : -1;
    const key = rows[at].invoice_key;
    setPicked((p) => {
      const next = new Set(p);
      if (from >= 0) for (const r of rows.slice(Math.min(from, at), Math.max(from, at) + 1)) next.add(r.invoice_key);
      else if (!next.delete(key)) next.add(key);
      return next;
    });
    anchor.current = key;
  };
  const checkAll = async () => {
    // Picked invoices are checked even if they were before; the whole batch leaves those out.
    const saved = await restored.current;
    const todo = rows.filter((r) => {
      const state = checksNow.current.get(r.invoice_key)?.state;
      return state !== 'busy' && (picked.size ? picked.has(r.invoice_key) : state !== 'done' && !saved.has(r.invoice_key));
    });
    if (todo.length === 0) return setSummary(picked.size ? 'The picked invoices are being checked already.' : 'Every invoice in this batch is already checked.');
    if (!window.confirm(`Run the AI check on ${todo.length} invoice${todo.length === 1 ? '' : 's'}? Each one uses AI credit, and a failed "put on hold" policy holds the invoice. Keep this window open until it finishes.`)) return;
    stopAll.current = false;
    setPicked(new Set());
    setSummary('');
    setAll({ job: 'check', done: 0, total: todo.length, stopping: false });
    const count = { passed: 0, failed: 0, unsure: 0, error: 0 };
    let inARow = 0;
    let lastError = '';
    let cost = 0;
    let unpriced = 0;
    try {
      if (checkItems(policiesFor(await loadPolicies(), account.label)).length === 0) throw new Error('No policy applies to this carrier. Add one on the AI policies tab.');
      await atMost(2, todo, async (inv) => {
        // After several failures in a row the cause is not the invoice: stop instead of going through the batch.
        if (closed.current || stopAll.current || inARow >= 4) return;
        const slot = store.current.get(inv.invoice_key);
        let own: Loaded | null = null;
        let result: Checked;
        setChecks((m) => new Map(m).set(inv.invoice_key, { state: 'busy' }));
        try {
          const ready = slot?.state === 'ready' ? slot.loaded : (own = await loadInvoice(account, inv, rules, invoiceLengths));
          if (closed.current || stopAll.current) {
            setChecks((m) => {
              const next = new Map(m);
              next.delete(inv.invoice_key);
              return next;
            });
            return;
          }
          result = await checkInvoice(inv, ready, false);
        } catch (err) {
          result = { state: 'error', message: err instanceof Error ? err.message : 'Could not get the documents' };
          setChecks((m) => new Map(m).set(inv.invoice_key, result));
        } finally {
          if (own) letGo(own);
        }
        if (result.state !== 'busy') {
          if (result.cost != null) cost += result.cost;
          else if (result.state === 'done') unpriced += 1;
        }
        if (result.state === 'error') {
          count.error += 1;
          inARow += 1;
          lastError = result.message;
        } else if (result.state === 'done') {
          inARow = 0;
          if (result.results.some((r) => r.status === 'fail')) count.failed += 1;
          else if (result.results.some((r) => r.status === 'unsure')) count.unsure += 1;
          else count.passed += 1;
        }
        setAll((a) => a && { ...a, done: a.done + 1 });
      });
      const checkedNow = count.passed + count.failed + count.unsure;
      setSummary(`AI check ${checkedNow + count.error < todo.length ? 'stopped' : 'finished'}: ${count.passed} passed, ${count.failed} failed, ${count.unsure} unsure${count.error ? `, ${count.error} not checked (${lastError})` : ''}. Cost about ${formatCost(cost)}${unpriced ? `, not counting ${unpriced} with no known price` : ''}.`);
    } catch (err) {
      setSummary(err instanceof Error ? err.message : 'The check could not be run');
    } finally {
      setAll(null);
    }
  };
  const sortAll = async () => {
    const saved = await restored.current;
    const todo = rows.filter((r) => (picked.size ? picked.has(r.invoice_key) : !sorted.has(r.invoice_key) && !saved.has(r.invoice_key) && checksNow.current.get(r.invoice_key)?.state !== 'done'));
    if (todo.length === 0) return setSummary('Every invoice in this batch is already sorted.');
    if (!window.confirm(`Sort the pages of ${todo.length} invoice${todo.length === 1 ? '' : 's'} with AI? Each one uses a little AI credit. Nothing is checked or put on hold.`)) return;
    stopAll.current = false;
    setPicked(new Set());
    setSummary('');
    setAll({ job: 'sort', done: 0, total: todo.length, stopping: false });
    let good = 0;
    let failed = 0;
    let inARow = 0;
    let lastError = '';
    let cost = 0;
    let unpriced = 0;
    const models = new Set<string>();
    const mark = (key: number, on: boolean) =>
      setSorting((now) => {
        const next = new Set(now);
        if (on) next.add(key);
        else next.delete(key);
        return next;
      });
    try {
      // The one on screen first, so work can start on it.
      await atMost(2, [...todo].sort((x, y) => Number(y.invoice_key === currentKey.current) - Number(x.invoice_key === currentKey.current)), async (inv) => {
        if (closed.current || stopAll.current || inARow >= 4) return;
        const slot = store.current.get(inv.invoice_key);
        let own: Loaded | null = null;
        mark(inv.invoice_key, true);
        try {
          const ready = slot?.state === 'ready' ? slot.loaded : (own = await loadInvoice(account, inv, rules, invoiceLengths));
          if (closed.current || stopAll.current) return;
          const result = await sortInvoice(inv, ready);
          good += 1;
          if (result.model) models.add(result.model);
          inARow = 0;
          if (result.cost != null) cost += result.cost;
          else unpriced += 1;
        } catch (err) {
          failed += 1;
          inARow += 1;
          lastError = err instanceof Error ? err.message : 'Could not sort the pages';
        } finally {
          if (own) letGo(own);
          mark(inv.invoice_key, false);
        }
        setAll((a) => a && { ...a, done: a.done + 1 });
      });
      setSummary(`Sorting ${good + failed < todo.length ? 'stopped' : 'finished'}${models.size ? ` with ${[...models].join(', ')}` : ''}: ${good} sorted${failed ? `, ${failed} not sorted (${lastError})` : ''}. Cost about ${formatCost(cost)}${unpriced ? `, not counting ${unpriced} with no known price` : ''}.`);
    } finally {
      setAll(null);
    }
  };
  /** The latest decisions, for a check that finishes later. */
  const decided = useRef(reviews);
  decided.current = reviews;
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const k = e.key.toLowerCase();
    if (k === 'arrowleft') go(index - 1);
    else if (k === 'arrowright') go(index + 1);
    // A held key must not run through the batch.
    else if (k === 'enter') {
      if (!e.repeat) markDone();
    } else if (k === 'h') toggleHold();
    else if (k === 'b') toggleBroker();
    else if (k === 'r' || k === 'd') {
      const page = (pop.win?.document ?? document).querySelector<HTMLElement>('[data-page]:hover')?.dataset.page;
      if (!page) return;
      movePage(page, k === 'r' ? 'rc' : 'bol');
    } else return;
    // Also stops Enter from pressing whichever button was clicked last.
    e.preventDefault();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    // The paperwork window passes its keys on to this one.
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const held = useMemo(() => issueRows(batch.invoices, reviews), [batch.invoices, reviews]);
  const emailIssues = async () => {
    try {
      const [rows, cc] = await Promise.all([withLoadNumbers(account.id, held), loadTeamEmails()]);
      await copyIssuesEmail(rows);
      setEmailed(true);
      window.setTimeout(() => setEmailed(false), 4000);
      window.location.href = mailtoLink(mailtoAddresses(clientEmail).split(',').filter(Boolean), issuesSubject(batch.batch_no), cc);
    } catch {
      window.alert('Could not copy the email. Allow clipboard access and try again.');
    }
  };
  // Pages the person moved to the other side, by invoice and page.
  const [moves, setMoves] = useState<Map<string, PageKind>>(savedMoves);
  const movesNow = useRef(moves);
  movesNow.current = moves;
  const [swapped, setSwapped] = useState(false);
  /** Both sides show every page but the invoice, one in reading order and the other in reverse. */
  const [bothWays, setBothWays] = useState(() => localStorage.getItem('opsdesk.bothWays') === '1');
  const toggleBothWays = () =>
    setBothWays((v) => {
      localStorage.setItem('opsdesk.bothWays', v ? '0' : '1');
      return !v;
    });
  /** What the AI check stamped pages as, for as long as the window is open. */
  const [stamps, setStamps] = useState<Map<string, PageKind>>(new Map());
  const pages = useMemo(() => (loaded ? loaded.pages.map((p) => ({ ...p, kind: moves.get(`${invoice.invoice_key}|${p.key}`) ?? stamps.get(`${invoice.invoice_key}|${p.key}`) ?? p.kind })) : []), [loaded, moves, stamps, invoice.invoice_key]);
  // AI checks run earlier on this computer come back with the batch.
  const restored = useRef<Promise<Set<number>>>(Promise.resolve(new Set<number>()));
  useEffect(() => {
    let alive = true;
    restored.current = (async () => {
      const found = new Map<number, Extract<Checked, { state: 'done' }>>();
      await Promise.all(
        batch.invoices.map(async ({ invoice_key }) => {
          const entry = await readCache<Extract<Checked, { state: 'done' }>>(checkName(account.id, invoice_key));
          if (entry) found.set(invoice_key, entry.value);
        })
      );
      if (alive && found.size) {
        // A check run since the window opened is the newer one.
        setChecks((m) => new Map([...found, ...m]));
        setStamps((m) => new Map([...[...found].flatMap(([key, c]) => c.pages.filter((p) => p.kind === 'rc' || p.kind === 'bol').map((p) => [`${key}|${p.key}`, p.kind] as const)), ...m]));
      }
      return new Set(found.keys());
    })();
    return () => {
      alive = false;
    };
  }, [account.id, batch.invoices]);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const found = new Map<number, SavedSort>();
      await Promise.all(
        batch.invoices.map(async ({ invoice_key }) => {
          const entry = await readCache<SavedSort>(sortName(account.id, invoice_key));
          if (entry) found.set(invoice_key, entry.value);
        })
      );
      if (!alive || !found.size) return;
      setSorted((m) => new Map([...found, ...m]));
      setStamps((m) => new Map([...[...found].flatMap(([key, v]) => v.stamps.map(([page, kind]) => [`${key}|${page}`, kind] as const)), ...m]));
    })();
    return () => {
      alive = false;
    };
  }, [account.id, batch.invoices]);
  // A chip was clicked: rate con and invoice pages open on the left, everything else on the right.
  const [marksOpen, setMarksOpen] = useState(false);
  const [jump, setJump] = useState<{ side: 'l' | 'r'; key: string; n: number; kinds?: MarkKind[]; text?: string } | null>(null);
  const [notice, setNotice] = useState('');
  const cycle = useRef<Record<string, number>>({});
  const jumpTo = (page: ReviewPage, kinds?: MarkKind[], text?: string) => setJump((j) => ({ side: bothWays || page.kind === 'rc' || page.kind === 'invoice' ? 'l' : 'r', key: page.key, n: (j?.n ?? 0) + 1, kinds, text }));
  // Number keys go to the next page that has that kind of highlighted word (1 load number, 2 rate, 3 carrier, 4 domain, 5 stops).
  const focusMark = (kind: MarkKind) => {
    // The rate is marked as the rate con amount or, when it equals what was billed, as the billed amount: either counts.
    const kinds: MarkKind[] = kind === 'amount' ? ['amount', 'billed'] : [kind];
    const hits = loaded ? pages.filter((p) => p.kind !== 'invoice' && kinds.some((k) => loaded.markPages.get(p.key)?.has(k))) : [];
    if (hits.length === 0) {
      setNotice(`No ${MARKS[kind].label} found on the pages`);
      window.setTimeout(() => setNotice(''), 2500);
      return;
    }
    const id = `${invoice.invoice_key}:${kind}`;
    const next = ((cycle.current[id] ?? -1) + 1) % hits.length;
    cycle.current[id] = next;
    const page = hits[next];
    setShown((s) => new Set([...s, ...kinds]));
    setNotice(hits.length > 1 ? `${MARKS[kind].label}: ${next + 1} of ${hits.length} pages` : '');
    setJump((j) => ({ side: bothWays || page.kind === 'rc' ? 'l' : 'r', key: page.key, n: (j?.n ?? 0) + 1, kinds }));
  };
  const focusRef = useRef(focusMark);
  focusRef.current = focusMark;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const kind = (Object.keys(MARKS) as MarkKind[]).find((k) => MARKS[k].key === e.key);
      if (kind) {
        e.preventDefault();
        focusRef.current(kind);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // Ctrl+C with nothing selected copies the load number of the invoice on screen.
  const loadNow = (invoice.po?.trim() || loaded?.base.portalLoad.trim() || '');
  const loadRef = useRef(loadNow);
  loadRef.current = loadNow;
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (window.getSelection()?.toString()) return;
      if (!loadRef.current) return;
      e.preventDefault();
      e.clipboardData?.setData('text/plain', loadRef.current);
      setNotice(`Copied load ${loadRef.current}`);
      window.setTimeout(() => setNotice(''), 1500);
    };
    document.addEventListener('copy', onCopy);
    return () => document.removeEventListener('copy', onCopy);
  }, []);
  const movePage = (key: string, to: PageKind) =>
    setMoves((m) => {
      const next = new Map(m).set(`${invoice.invoice_key}|${key}`, to);
      keep(MOVES_KEY, JSON.stringify([...next].slice(-2000)));
      return next;
    });
  // Each side starts on its own documents (rate con left, BOL and the rest right), so no page shows on both. The pages
  // are shown at once; only when no rate con could be told from the text are the sides sorted again, once, after the
  // scanned pages have been read.
  const left: Filter = pages.some((p) => p.kind === 'rc') ? 'rc' : 'all';
  const right: Filter = pages.some((p) => p.kind === 'bol' || p.kind === 'other') ? 'rest' : 'all';
  const unsorted = !!loaded && loaded.scanning > 0 && !pages.some((p) => p.kind === 'rc');

  const last = rows.length - 1;
  const nav = 'flex h-7 w-7 items-center justify-center rounded-md border border-border text-ink hover:border-accent disabled:opacity-30';
  const title = `${account.label} · batch ${batch.batch_no}`;
  const body = (
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-surface">
          <div className="flex items-baseline justify-between border-b border-border px-3 py-2">
            <span className="text-[10px] font-medium uppercase tracking-widest text-label">Invoices</span>
            <span className="text-[11px] tabular-nums text-muted">{reviewed.size} of {batch.invoices.length} reviewed{held.length > 0 && <span className="text-red"> · {held.length} on hold</span>}</span>
          </div>
          <div className="flex h-1.5 shrink-0 bg-border" aria-hidden>
            <span className="bg-green" style={{ width: `${((reviewed.size - held.length) / Math.max(1, batch.invoices.length)) * 100}%` }} />
            <span className="bg-red" style={{ width: `${(held.length / Math.max(1, batch.invoices.length)) * 100}%` }} />
          </div>
          {spend && (
            <div className="shrink-0 border-b border-border px-3 py-1.5 text-[11px] text-muted" title="Estimated from list prices: every AI run on this batch from this browser">
              <div className="flex items-baseline justify-between gap-2">
                <span>AI cost, this batch</span>
                <span className="text-xs font-semibold tabular-nums text-ink">{formatCost(spend.sort + spend.check)}</span>
              </div>
              <div className="tabular-nums">
                Sorting {formatCost(spend.sort)} · Review {formatCost(spend.check)}
                {spend.unknown > 0 && ` · ${spend.unknown} run${spend.unknown === 1 ? '' : 's'} not priced`}
              </div>
            </div>
          )}
          <div className="flex items-center gap-1 border-b border-border px-2 py-1.5">
            <span className="shrink-0 pl-1 text-[10px] uppercase tracking-widest text-label">Sort</span>
            {SORTS.map(([by, name]) => (
              <button
                key={by}
                type="button"
                onClick={() => setSort((s) => (s.by === by ? { by, desc: !s.desc } : { by, desc: false }))}
                className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] ${sort.by === by ? 'bg-accent font-semibold text-white' : 'text-muted hover:text-ink'}`}
                title={`Sort by ${name}`}
              >
                {name}
                {sort.by === by ? (sort.desc ? ' ↓' : ' ↑') : ''}
              </button>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1 text-[10px] text-muted">
            {picked.size ? (
              <>
                <span className="flex-1 font-semibold text-accent">{picked.size} selected for AI</span>
                <button type="button" className="hover:text-ink" onClick={() => setPicked(new Set())}>Clear</button>
              </>
            ) : (
              <span>Ctrl or Shift+click to select for AI</span>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {rows.map((row, i) => (
              <button key={row.invoice_key} type="button" onClick={(e) => (e.ctrlKey || e.metaKey || e.shiftKey ? pick(i, e.shiftKey) : go(i))} aria-pressed={picked.has(row.invoice_key)} className={`select-none ${picked.has(row.invoice_key) ? '!bg-accent/25 ' : ''}${checks.get(row.invoice_key)?.state === 'busy' ? 'relative z-10 outline outline-2 -outline-offset-2 outline-accent ' : ''}flex w-full items-center gap-2 border-b border-l-[3px] border-b-border px-3 py-2 text-left ${records[brokerKey(row.customer)]?.credit?.noBuy ? (i === index ? 'border-l-red bg-red/20' : 'border-l-red bg-red/10 hover:bg-red/15') : i === index ? 'border-l-accent bg-accent/10' : 'border-l-transparent hover:bg-accent/5'}`}>
                {(() => {
                  const r = reviews.get(row.invoice_key);
                  return (
                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] ${r?.status === 'hold' ? 'bg-red text-white' : r ? 'bg-green text-white' : 'border border-border text-transparent'}`} title={r ? `${r.status === 'hold' ? 'On hold' : 'Good'} · ${r.by}` : 'Not reviewed'}>
                      {r?.status === 'hold' ? '!' : '✓'}
                    </span>
                  );
                })()}
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-semibold tabular-nums text-ink">{picked.has(row.invoice_key) && <span className="mr-1 text-accent">✦</span>}<CopyText value={row.invoice_no}>#{row.invoice_no}</CopyText></span>
                    <span className="text-xs tabular-nums text-ink">{money(row.amount)}</span>
                  </span>
                  <span className="flex items-center gap-1.5 text-[11px] text-muted">
                    <span className="truncate">{row.customer}</span>
                    {(() => {
                      const rec = records[brokerKey(row.customer)];
                      return (
                        <>
                          {rec?.credit?.noBuy && <span className="shrink-0 rounded bg-red px-1.5 text-[9px] font-bold uppercase tracking-wide text-white" title={`No buy: ${rec.credit.noBuy}`}>No buy</span>}
                          {rec?.warning && <span className="shrink-0 rounded border border-yellow bg-yellow/15 px-1.5 text-[9px] font-bold uppercase text-yellow" title={rec.warning}>Warning</span>}
                          {creditUnread.has(brokerKey(row.customer)) && <span className="shrink-0 rounded border border-border px-1.5 text-[9px] font-semibold uppercase text-muted" title="No credit record from FactorSoft in the last day, so No buy is not known">Credit not checked</span>}
                        </>
                      );
                    })()}
                    {(() => {
                      const st = standing[invoiceKeyOf(row.customer)];
                      const l = st ? standingLines(st) : [];
                      return l.length > 0 && <span className={`shrink-0 rounded px-1.5 text-[9px] font-bold uppercase ${l.some((x) => x.tone === 'red') ? 'bg-red text-white' : 'border border-yellow text-yellow'}`} title={l.map((x) => x.text).join('\n')}>{st.claims.length ? 'Claim' : 'Limit'}</span>;
                    })()}
                    {(() => {
                      const v = web.hasLogin(row.customer) ? judgeWeb(web.lookupFor(row), row.amount) : null;
                      return v && v.tone !== 'wait' && <span className={`shrink-0 text-[9px] font-bold ${v.tone === 'ok' ? 'text-green' : v.tone === 'bad' ? 'text-red' : 'text-yellow'}`} title={v.text}>Site {v.tone === 'ok' ? '✓' : v.tone === 'bad' ? '✗' : '?'}</span>;
                    })()}
                    {webTagOf(row.customer) && <span className="shrink-0 rounded-full border border-accent/50 bg-accent/10 px-1.5 text-[9px] font-semibold text-accent" title="This broker verifies rates on the web">{webTagOf(row.customer)}</span>}
                    {(() => {
                      const c = checks.get(row.invoice_key);
                      if (!c || c.state === 'busy') return null;
                      const status = c.state === 'error' ? 'error' : c.results.some((r) => r.status === 'fail') ? 'fail' : c.results.some((r) => r.status === 'unsure') ? 'unsure' : 'pass';
                      const [mark, tone] = { pass: ['AI ✓', 'text-green'], fail: ['AI ✗', 'text-red'], unsure: ['AI ?', 'text-yellow'], error: ['AI !', 'text-muted'] }[status];
                      return <span className={`shrink-0 text-[9px] font-bold ${tone}`} title={c.state === 'error' ? c.message : `AI check: ${status}`}>{mark}{c.cost != null && <span className="ml-1 font-normal tabular-nums text-muted">{formatCost(c.cost)}</span>}</span>;
                    })()}
                    {store.current.get(row.invoice_key)?.state === 'ready' && <span className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-green" title="Ready" />}
                    {store.current.get(row.invoice_key)?.state === 'loading' && <span className="ml-auto h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-yellow" title="Preparing…" />}
                  </span>
                  {checks.get(row.invoice_key)?.state === 'busy' && (
                    <span className="mt-0.5 flex w-fit animate-pulse items-center gap-1 rounded bg-accent px-1.5 text-[10px] font-bold uppercase tracking-wide text-white" role="status">
                      ✦ AI reviewing
                    </span>
                  )}
                  {sorting.has(row.invoice_key) && (
                    <span className="mt-0.5 flex w-fit animate-pulse items-center gap-1 rounded bg-accent px-1.5 text-[10px] font-bold uppercase tracking-wide text-white" role="status">
                      ✦ AI sorting
                    </span>
                  )}
                  {!sorting.has(row.invoice_key) && sorted.has(row.invoice_key) && (
                    <span className="block text-[10px] text-muted" title={`The AI separated this invoice's pages${sorted.get(row.invoice_key)!.model ? ` (${sorted.get(row.invoice_key)!.model})` : ''}`}>
                      ✓ Pages sorted{sorted.get(row.invoice_key)!.cost != null && ` · ${formatCost(sorted.get(row.invoice_key)!.cost!)}`}
                    </span>
                  )}
                  {row.po?.trim() && <span className="block truncate text-[11px] tabular-nums text-muted">Load <CopyText value={row.po.trim()} /></span>}
                </span>
              </button>
            ))}
          </div>
        </aside>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
            <div className="flex min-w-0 flex-1 items-baseline gap-2">
              <CopyText value={invoice.invoice_no} className="text-sm font-semibold tabular-nums text-ink">#{invoice.invoice_no}</CopyText>
              <span className="text-sm font-semibold tabular-nums text-ink">{money(invoice.amount)}</span>
              {invoice.po?.trim() && <span className="text-xs tabular-nums text-muted">Load <CopyText value={invoice.po.trim()} /></span>}
              <span className="truncate text-xs text-muted">{invoice.customer} · {index + 1}/{batch.invoices.length}</span>
              {(() => {
                const rec = records[brokerKey(invoice.customer)];
                return (
                  <>
                    {creditUnread.has(brokerKey(invoice.customer)) && <span className="shrink-0 self-center rounded border border-border px-2 py-0.5 text-xs font-semibold text-muted" title="No credit record from FactorSoft in the last day, so No buy is not known">Credit not checked</span>}
                    {rec?.credit?.noBuy && <span className="shrink-0 self-center rounded bg-red px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-white" title={rec.credit.noBuy}>No buy</span>}
                    {rec?.warning && <span className="min-w-0 shrink self-center truncate rounded border border-yellow bg-yellow/15 px-2 py-0.5 text-xs font-semibold text-yellow" title={rec.warning}>⚠ {rec.warning}</span>}
                  </>
                );
              })()}
            </div>
            <RateVerification customer={invoice.customer} record={records[brokerKey(invoice.customer)]} loads={rvLoads(batch.invoices, invoice.customer, account.label, (k) => reviews.get(k)?.note ?? '')} accountId={account.id} invoiceNo={invoice.invoice_no} />
            {held.length > 0 && (
              <button type="button" className="h-7 rounded-md border border-border px-2.5 text-xs text-ink hover:border-accent" onClick={() => void emailIssues()} title="Copy the issues as a table and open an email to the client to paste it into">
                {emailed ? 'Copied: paste it in the email' : `Email issues (${held.length})`}
              </button>
            )}
            <button type="button" aria-pressed={aiOpen} className={`h-7 rounded-md border px-2.5 text-xs ${aiOpen ? 'border-accent bg-accent/10 text-accent' : 'border-border text-ink hover:border-accent'}`} onClick={() => (aiOpen ? setAiOpen(false) : checked ? setAiOpen(true) : void runCheck())} title="Check this invoice's paperwork against the AI policies">
              ✦ AI check{checked?.state === 'done' && checked.results.some((r) => r.status === 'fail') ? ` (${checked.results.filter((r) => r.status === 'fail').length})` : ''}
            </button>
            <button
              type="button"
              className="h-7 rounded-md border border-border px-2.5 text-xs tabular-nums text-ink hover:border-accent disabled:opacity-50"
              disabled={all?.job === 'check' || all?.stopping}
              onClick={() => {
                if (!all) return void sortAll();
                stopAll.current = true;
                setAll({ ...all, stopping: true });
              }}
              title={picked.size ? 'Separate rate cons from BOLs on the picked invoices with AI' : 'Separate rate cons from BOLs on every invoice with AI, before working on the batch'}
            >
              {all?.job !== 'sort' ? (picked.size ? `✦ Sort selected (${picked.size})` : '✦ Sort pages') : all.stopping ? 'Stopping…' : `Stop · ${all.done}/${all.total}`}
            </button>
            <button
              type="button"
              className="h-7 rounded-md border border-border px-2.5 text-xs tabular-nums text-ink hover:border-accent disabled:opacity-50"
              disabled={all?.job === 'sort' || all?.stopping}
              onClick={() => {
                if (!all) return void checkAll();
                stopAll.current = true;
                setAll({ ...all, stopping: true });
              }}
              title={picked.size ? 'Run the AI check on the picked invoices' : 'Run the AI check on every invoice in this batch. Ctrl+click invoices in the list to check only those.'}
            >
              {all?.job !== 'check' ? (picked.size ? `✦ Check selected (${picked.size})` : '✦ Check all') : all.stopping ? 'Stopping…' : `Stop · ${all.done}/${all.total}`}
            </button>
            <button type="button" aria-pressed={brokerOpen} className={`h-7 rounded-md border px-2.5 text-xs ${brokerOpen ? 'border-accent bg-accent/10 text-accent' : 'border-border text-ink hover:border-accent'}`} onClick={toggleBroker} title="Show everything about the broker (B)">
              Broker <kbd className="text-[10px] text-muted">B</kbd>
            </button>
            <button type="button" className={`h-7 rounded-md border px-2.5 text-xs ${mine?.status === 'hold' ? 'border-red bg-red/10 text-red' : 'border-border text-ink hover:border-red'}`} onClick={toggleHold} title="Put this invoice on hold: something is wrong with it (H)">
              {mine?.status === 'hold' ? 'On hold ✕' : 'Hold'} <kbd className="text-[10px] opacity-60">H</kbd>
            </button>
            <button type="button" className={nav} disabled={index === 0} onClick={() => go(index - 1)} title="Previous invoice (←)">←</button>
            <button type="button" className={nav} disabled={index === last} onClick={() => go(index + 1)} title="Next invoice (→)">→</button>
            <button type="button" className="h-7 rounded-md bg-accent px-2.5 text-xs font-semibold text-white hover:opacity-90" onClick={markDone}>
              {mine?.status === 'hold' ? 'Keep hold' : '✓ Reviewed'}{index < last ? ' & next' : ''} ↵
            </button>
          </div>
          {summary && (
            <p className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1 text-[11px] text-ink" role="status">
              <span className="flex-1">{summary}</span>
              <button type="button" className="text-muted hover:text-ink" aria-label="Dismiss" onClick={() => setSummary('')}>✕</button>
            </p>
          )}
          {(others || saveError) && (
            <p className="shrink-0 border-b border-border px-3 py-1 text-[11px] text-yellow">
              {saveError || `${others!.email} is also working on this batch`}
            </p>
          )}
          {mine?.status === 'hold' && (
            <div className="flex shrink-0 items-center gap-2 border-b border-border bg-red/5 px-3 py-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-red">Issue</span>
              <input
                key={invoice.invoice_key}
                autoFocus
                className="min-w-0 flex-1 border border-border bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent"
                placeholder="What is wrong? Goes in the email to the client. Enter saves it and goes to the next invoice."
                value={mine.note}
                onChange={(e) => decide(invoice.invoice_key, 'hold', e.target.value, 700)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') e.currentTarget.blur();
                  if (e.key !== 'Enter' || e.repeat || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  e.stopPropagation();
                  // Saved now, without waiting out the typing pause.
                  decide(invoice.invoice_key, 'hold', e.currentTarget.value);
                  e.currentTarget.blur();
                  go(index + 1);
                }}
              />
              {mine.by && <span className="shrink-0 text-[10px] text-muted">{mine.by}</span>}
            </div>
          )}
          <BrokerDomains name={invoice.customer} facts={facts} system={system[brokerKey(invoice.customer)]} asked={!creditUnread.has(brokerKey(invoice.customer))} onRateCon={loaded?.found.filter((f) => f.kind === 'domain').map((f) => f.text) ?? []} checks={loaded?.checks} onFocus={focusMark} />
          {(() => {
            const st = standing[invoiceKeyOf(invoice.customer)];
            const lines = st ? standingLines(st) : [];
            return lines.length > 0 && (
              <div className="shrink-0 space-y-px border-b border-border" role="alert">
                {lines.map((l) => <p key={l.text} className={`px-3 py-1 text-[11px] font-semibold ${l.tone === 'red' ? 'bg-red/15 text-red' : 'bg-yellow/10 text-yellow'}`}>{l.tone === 'red' ? '⚠ ' : ''}{l.text}</p>)}
              </div>
            );
          })()}
          {(() => {
            if (!web.hasLogin(invoice.customer)) return null;
            const found = web.lookupFor(invoice);
            const verdict = judgeWeb(found, invoice.amount);
            const tone = { ok: 'text-green', bad: 'bg-red/15 text-red', warn: 'bg-yellow/10 text-yellow', wait: 'text-muted' };
            return (
              <div className={`flex shrink-0 items-center gap-2 border-b border-border px-3 py-1 text-[11px] font-semibold ${verdict ? tone[verdict.tone] : 'text-muted'}`}>
                <span className="min-w-0 flex-1 break-words">{verdict ? `${verdict.tone === 'ok' ? '✓' : verdict.tone === 'wait' ? '…' : '⚠'} ${verdict.text}` : web.loadOf(invoice) ? 'Website lookup: not asked yet' : loaded ? 'Website lookup: this invoice has no load number' : 'Website lookup: reading the documents…'}</span>
                {found && found.steps.length > 0 && (
                  <details className="relative shrink-0 font-normal">
                    <summary className="cursor-pointer text-accent hover:underline">What it did</summary>
                    <ol className="absolute right-0 z-20 mt-1 w-72 list-decimal space-y-0.5 rounded border border-border bg-panel p-2 pl-6 text-[11px] font-normal text-ink shadow-lg">
                      {found.steps.map((s, i) => <li key={i}>{s.text}</li>)}
                    </ol>
                  </details>
                )}
                {found && found.status === 'queued' && Date.now() - new Date(found.createdAt).getTime() > 90_000 && <span className="shrink-0 font-normal text-yellow">Is the worker running?</span>}
                {found?.screenshot && <a href={found.screenshot} target="_blank" rel="noreferrer" className="shrink-0 font-normal text-accent hover:underline">Screenshot</a>}
                {web.loadOf(invoice) && found?.status !== 'queued' && found?.status !== 'running' && <button type="button" className="shrink-0 font-normal text-accent hover:underline" onClick={() => void web.again(invoice).catch(() => {})}>{found ? 'Look up again' : 'Look up'}</button>}
              </div>
            );
          })()}
          {notice && <p className="shrink-0 border-b border-border px-3 py-1 text-[11px] font-medium text-accent" role="status">{notice}</p>}
          {loaded && marksOpen && (
            <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border bg-surface px-2 py-1" title="Click a tag to hide or show its marks on the pages">
              {loaded.found.map((f, i) => (
                <button key={i} type="button" onClick={() => toggle(f.kind)} title={shown.has(f.kind) ? `Hide ${MARKS[f.kind].label}` : `Show ${MARKS[f.kind].label}`} className={`flex items-center gap-1 rounded-full border border-border px-2 py-px text-[10px] text-ink hover:border-accent ${shown.has(f.kind) ? '' : 'opacity-40'}`}>
                  <span className="h-2 w-2 rounded-full" style={{ background: MARKS[f.kind].color, outline: '1px solid rgba(100,116,139,0.35)' }} />
                  {f.text}
                  {MARKS[f.kind].key && <kbd className="ml-0.5 text-[9px] text-muted">{MARKS[f.kind].key}</kbd>}
                </button>
              ))}
            </div>
          )}
          {loaded?.note && <p className="shrink-0 border-b border-border px-3 py-1 text-[11px] text-yellow">{loaded.note}</p>}
          {error ? (
            <p className="p-6 text-sm text-red">{error}</p>
          ) : !loaded ? (
            <p className="p-6 text-sm text-muted">Downloading the documents…</p>
          ) : (
            <>
              {pop.container && (
                <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted">
                  <div className="space-y-2">
                    <div className="text-ink">The paperwork is open in its own window.</div>
                    <div>Drag it to your other screen. Changing the invoice here changes it there.</div>
                    <div className="flex justify-center gap-2">
                      <button type="button" onClick={() => pop.win?.focus()} className="rounded border border-border px-3 py-1 text-ink hover:border-accent">Show the window</button>
                      <button type="button" onClick={pop.close} className="rounded border border-accent px-3 py-1 font-semibold text-accent">Bring it back here</button>
                    </div>
                  </div>
                </div>
              )}
              {popBlocked && !pop.container && <p className="shrink-0 border-b border-border bg-yellow/10 px-3 py-1 text-[11px] text-yellow">The browser blocked the new window. Allow pop-ups for this site and press Pop out again.</p>}
              {(() => {
                const paperwork = (
                  <>
                    <PageStrip bothWays={bothWays} onBothWays={toggleBothWays} pages={pages} onJump={jumpTo} marksOpen={marksOpen} onMarks={() => setMarksOpen((o) => !o)} notice="" onMove={movePage} onSwap={() => setSwapped((v) => !v)} onPopOut={pop.container ? undefined : () => setPopBlocked(!pop.open(`Paperwork · ${account.label} · #${invoice.invoice_no}`))} />
                    <div className="flex min-h-0 flex-1 divide-x divide-border">
                <Pane order={bothWays ? (swapped ? 'up' : 'down') : undefined} key={`l${invoice.invoice_key}${swapped}${unsorted}${sorted.has(invoice.invoice_key)}${bothWays}`} pages={pages} docs={loaded.docs} terms={terms} shown={shown} start={swapped ? right : left} segments={loaded.segments} onMove={movePage} jump={jump?.side === 'l' ? jump : undefined} />
                <Pane order={bothWays ? (swapped ? 'down' : 'up') : undefined} key={`r${invoice.invoice_key}${swapped}${unsorted}${sorted.has(invoice.invoice_key)}${bothWays}`} pages={pages} docs={loaded.docs} terms={terms} shown={shown} start={swapped ? left : right} segments={loaded.segments} onMove={movePage} jump={jump?.side === 'r' ? jump : undefined} />
                    </div>
                  </>
                );
                return pop.container ? createPortal(paperwork, pop.container) : paperwork;
              })()}
            </>
          )}
        </div>
        {aiOpen && (
          <AiCheck
            done={!checked ? null : checked.state === 'busy' ? { busy: true } : checked.state === 'error' ? { error: checked.message } : checked}
            waiting={!(loaded && loaded.scanning === 0)}
            canRun={!!loaded && loaded.scanning === 0 && checked?.state !== 'busy'}
            allPages={pages}
            pageText={new Map([...(loaded?.base.read ?? []).map((p) => [pageKey(p), p.lines.join(' ')] as const), ...[...(loaded?.segments ?? [])].map(([k, v]) => [k, v.map((x) => x.text).join(' ')] as const)])}
            system={{ load: loaded?.base.portalLoad ?? '', billed: invoice.amount != null ? money(invoice.amount) : '' }}
            onRun={() => void runCheck()}
            onClose={() => setAiOpen(false)}
            onOpen={(page, kinds, text) => {
              const full = pages.find((p) => p.key === page.key);
              if (kinds) setShown((v) => new Set([...v, ...kinds]));
              if (full) jumpTo(full, kinds, text);
            }}
            onKind={focusMark}
            onHold={() => {
              if (checked?.state !== 'done') return;
              decide(invoice.invoice_key, 'hold', [mine?.note.trim(), ...checked.results.filter((r) => r.status === 'fail').map((r) => `${r.policy.title}: ${r.detail}`)].filter(Boolean).join('; ').slice(0, 4000));
            }}
          />
        )}
        {brokerOpen && (
          <aside className="w-80 shrink-0 overflow-y-auto border-l border-border bg-panel" aria-label="Broker">
            <BrokerInfo key={brokerKey(invoice.customer)} name={invoice.customer} facts={facts} system={system[brokerKey(invoice.customer)]} onRateCon={loaded?.found.filter((f) => f.kind === 'domain').map((f) => f.text) ?? []} record={records[brokerKey(invoice.customer)]} loads={rvLoads(batch.invoices, invoice.customer, account.label, (k) => reviews.get(k)?.note ?? '')} />
          </aside>
        )}
      </div>
  );
  if (!standalone) {
    return (
      <FloatingWindow title={title} storageKey="opsdesk.reviewWindow" onClose={onClose} wide>
        {body}
      </FloatingWindow>
    );
  }
  return (
    <div className="popup fixed inset-0 z-[100] !m-0 flex flex-col bg-panel text-ink">
      <header className="flex shrink-0 items-center gap-3 border-b border-border bg-surface py-1.5 pl-4 pr-2">
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h1>
        <button type="button" className={buttonClass} onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())}>
          ⛶ Full screen
        </button>
        <button type="button" onClick={onClose} aria-label="Close" title="Close" className="px-2 py-1 text-sm text-muted hover:text-red">✕</button>
      </header>
      {body}
    </div>
  );
}

/** How many clients are asked for their day at the same time (each one is a portal login). */
const CLIENTS_AT_ONCE = 12;

/** The last day loaded, so switching tabs does not mean asking every client again. */
let lastDay: { day: string; scope: ReviewScope; rows: DayRow[]; failed: string[]; asked: number } | null = null;

export function BatchReviewPanel({ accounts, rules, facts, invoiceLengths }: { accounts: PortalAccount[]; rules: RuleBook; facts: BrokerFact[]; invoiceLengths: Record<string, number> }) {
  const [day, setDay] = useState(() => lastDay?.day ?? businessDay(new Date()));
  const [found, setFound] = useState<DayRow[] | null>(() => lastDay?.rows ?? null);
  const [failed, setFailed] = useState<string[]>(() => lastDay?.failed ?? []);
  /** Clients answered so far. */
  const [asked, setAsked] = useState(() => lastDay?.asked ?? 0);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<DayRow | null>(null);
  const { user, effectiveOwnerId } = useAuth();
  const userEmail = user?.email ?? '';
  const myTeam = effectiveOwnerId ?? '';
  const [scope, setScope] = useState<ReviewScope>(() => lastDay?.scope ?? 'mine');
  const [myClients, setMyClients] = useState<Set<number> | null>(null);
  // Who is on each batch (by row) and what was decided (by client, then invoice).
  const [claims, setClaims] = useState<Map<string, BatchClaim>>(new Map());
  const [reviews, setReviews] = useState<Map<number, Map<number, InvoiceReview>>>(new Map());
  const [statusError, setStatusError] = useState('');
  const [emailed, setEmailed] = useState<string | null>(null);
  /** Goes up whenever a load is started or dropped, so late answers from an older one are ignored. */
  const run = useRef(0);
  useEffect(() => () => void (run.current += 1), []);
  /** Stop pressed: what has arrived so far is shown. */
  const showSoFar = useRef(() => {});

  const status = useCallback(async (account: PortalAccount, list: DayBatch[], retry = true): Promise<void> => {
    const keys = list.map((b) => b.trans_key);
    try {
      const [c, r] = await Promise.all([loadClaims(account.id, keys), loadReviews(account.id, keys)]);
      setClaims((m) => {
        const next = new Map(m);
        for (const claim of c.values()) next.set(`${account.id}:${claim.transKey}`, claim);
        return next;
      });
      setReviews((m) => new Map(m).set(account.id, r));
    } catch (err) {
      // The database sometimes times out on a busy moment: ask once more before saying so.
      if (retry) {
        await new Promise((done) => window.setTimeout(done, 1500));
        return status(account, list, false);
      }
      setStatusError(`${account.label}: ${err instanceof Error ? err.message : 'Could not load the review status'}`);
    }
  }, []);
  // A day kept from before: what was decided on it may have changed since.
  useEffect(() => {
    const byAccount = new Map<PortalAccount, DayBatch[]>();
    for (const r of lastDay?.rows ?? []) byAccount.set(r.account, [...(byAccount.get(r.account) ?? []), r.batch]);
    void atMost(CLIENTS_AT_ONCE, [...byAccount], ([account, list]) => status(account, list));
  }, [status]);

  useEffect(() => {
    if (myTeam) void loadMyClientIds(myTeam).then(setMyClients).catch((err) => setStatusError(err instanceof Error ? err.message : 'Could not load your clients'));
  }, [myTeam]);
  const teams = useMemo(() => otherTeams(accounts, myTeam), [accounts, myTeam]);
  /** The clients a load asks, for the team picked. */
  const chosen = useMemo(() => accounts.filter((a) => inScope(a, scope, myTeam, myClients ?? new Set())), [accounts, scope, myTeam, myClients]);

  const stop = () => {
    run.current += 1;
    setLoading(false);
  };
  /** A different day or team: what is on screen no longer answers the question. */
  const reset = () => {
    stop();
    lastDay = null;
    setFound(null);
    setFailed([]);
  };

  const load = async () => {
    const mine = ++run.current;
    const current = () => run.current === mine;
    const rows: DayRow[] = [];
    const errors: string[] = [];
    let done = 0;
    setLoading(true);
    setFound(null);
    setFailed([]);
    setAsked(0);
    setStatusError('');
    setClaims(new Map());
    setReviews(new Map());
    lastDay = null;
    const order = new Map(accounts.map((a, i) => [a.id, i]));
    /** In the order of the client list, then by batch number. */
    const tidy = () => [...rows].sort((a, b) => order.get(a.account.id)! - order.get(b.account.id)! || a.batch.batch_no - b.batch.batch_no);
    showSoFar.current = () => setFound(tidy());
    const statuses: Promise<void>[] = [];
    await atMost(CLIENTS_AT_ONCE, chosen, async (account) => {
      if (!current()) return;
      try {
        const list = await fetchDayBatches(account.id, day);
        if (!current()) return;
        if (list.length) {
          rows.push(...list.map((batch) => ({ account, batch })));
          statuses.push(status(account, list));
        }
      } catch (err) {
        errors.push(`${account.label}: ${err instanceof Error ? err.message : 'could not load'}`);
        if (current()) setFailed([...errors]);
      }
      if (!current()) return;
      done += 1;
      setAsked(done);
      lastDay = { day, scope, rows: tidy(), failed: [...errors], asked: done };
    });
    // The rows appear together, each with its review status already there.
    await Promise.all(statuses);
    if (!current()) return;
    setFound(tidy());
    setLoading(false);
  };

  /** Review opens in its own browser window; over the page only when the browser blocks that. */
  const openReview = (r: DayRow) => {
    const url = reviewUrl(window.location.pathname, { accountId: r.account.id, transKey: r.batch.trans_key, day });
    const win = window.open(url, `opsdesk-review-${rowKey(r)}`, `popup=yes,left=0,top=0,width=${window.screen.availWidth},height=${window.screen.availHeight}`);
    if (!win) {
      setOpen(r);
      return;
    }
    win.focus();
    const list = (found ?? []).filter((x) => x.account.id === r.account.id).map((x) => x.batch);
    // Keeps the list in step while that window is open, and once more after it closes.
    const timer = window.setInterval(() => {
      if (win.closed) window.clearInterval(timer);
      void status(r.account, list);
    }, 5000);
  };

  const closeReview = () => {
    if (!open) return;
    const { account } = open;
    const list = (found ?? []).filter((r) => r.account.id === account.id).map((r) => r.batch);
    setOpen(null);
    void status(account, list);
    // Again shortly after: a note typed just before closing is still being saved.
    window.setTimeout(() => void status(account, list), 1500);
  };

  const sendIssues = async (r: DayRow, rows: IssueRow[]) => {
    try {
      // Copied first, while the browser still counts it as part of the click.
      await copyIssuesEmail(rows);
      setEmailed(rowKey(r));
      window.setTimeout(() => setEmailed(null), 4000);
      const [cc, to] = await Promise.all([loadTeamEmails(), r.account.client_id != null ? loadClientEmail(r.account.client_id).catch(() => '') : '']);
      window.location.href = mailtoLink(mailtoAddresses(to).split(',').filter(Boolean), issuesSubject(r.batch.batch_no), cc);
    } catch {
      window.alert('Could not copy the email. Allow clipboard access and try again.');
    }
  };

  return (
    <div className="space-y-3">
      <div className="panel-surface flex flex-wrap items-end gap-3 p-3">
        <div>
          <label className={labelClass}>Team</label>
          <select className={inputClass} value={scope} onChange={(e) => { reset(); setScope(e.target.value); }}>
            <option value="mine">My team's clients</option>
            {teams.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
            <option value="all">All teams</option>
          </select>
        </div>
        <div>
          <label className={labelClass}>Day</label>
          <input type="date" className={inputClass} value={day} onChange={(e) => { reset(); setDay(e.target.value); }} />
        </div>
        <button type="button" className="bg-accent px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50" disabled={loading || !day || (scope === 'mine' && !myClients) || chosen.length === 0} onClick={() => void load()}>
          {loading ? 'Loading…' : 'Load batches'}
        </button>
        {loading && (
          <button type="button" className={buttonClass} onClick={() => { stop(); showSoFar.current(); }}>
            Stop
          </button>
        )}
        {loading && <span className="text-xs tabular-nums text-muted" role="status">{asked} of {chosen.length} clients checked</span>}
        {!loading && found && <span className="text-xs tabular-nums text-muted">{found.length} batch{found.length === 1 ? '' : 'es'} · {asked} of {chosen.length} clients checked</span>}
        <p className="text-[11px] text-muted">Loads the day's batches for the team's clients. Review opens a batch in a split window: rate con on one side, BOLs and other documents on the other.</p>
      </div>
      {statusError && <p className="border border-border px-3 py-2 text-sm text-red">{statusError}</p>}
      {failed.length > 0 && (
        <details className="border border-border px-3 py-2 text-sm text-red">
          <summary className="cursor-pointer">{failed.length} client{failed.length === 1 ? '' : 's'} could not be loaded</summary>
          {failed.map((f) => (
            <div key={f} className="text-xs">{f}</div>
          ))}
        </details>
      )}
      {found &&
        (found.length === 0 ? (
          <p className="panel-surface px-4 py-6 text-center text-sm text-muted">No batches found for this day.</p>
        ) : (
          <BatchDayList rows={found} reviews={reviews} claims={claims} emailed={emailed} onReview={openReview} onSend={(r, rows) => void sendIssues(r, rows)} />
        ))}
      {open && <ReviewWindow account={open.account} batch={open.batch} userEmail={userEmail} rules={rules} facts={facts} invoiceLengths={invoiceLengths} onClose={closeReview} />}
    </div>
  );
}

/** The whole browser window for one batch, opened from the list by its address. */
export function StandaloneReview({ link }: { link: ReviewLink }) {
  const { user } = useAuth();
  const [uiV2] = useUiV2();
  useEffect(() => {
    document.documentElement.classList.toggle('ui-v2', uiV2);
  }, [uiV2]);
  const { facts } = useBrokerKnowledge();
  const [ready, setReady] = useState<{ account: PortalAccount; batch: DayBatch; rules: RuleBook; lengths: Record<string, number> } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    void (async () => {
      const [overview, batches, rules, lengths] = await Promise.all([
        fetchPortalUploads(),
        fetchDayBatches(link.accountId, link.day),
        loadRules().catch(() => ({}) as RuleBook),
        loadInvoiceLengths().catch(() => ({})),
      ]);
      const account = overview.accounts.find((a) => a.id === link.accountId);
      const batch = batches.find((b) => b.trans_key === link.transKey);
      if (!account || !batch || batch.invoices.length === 0) throw new Error('That batch has no invoices to review, or is no longer listed for that day.');
      document.title = `${account.label} · batch ${batch.batch_no}`;
      setReady({ account, batch, rules, lengths });
    })().catch((err) => setError(err instanceof Error ? err.message : 'Could not load the batch'));
  }, [link]);
  if (!ready) return <p className={`p-8 text-sm ${error ? 'text-red' : 'text-muted'}`}>{error || 'Opening the batch…'}</p>;
  return <ReviewWindow standalone account={ready.account} batch={ready.batch} userEmail={user?.email ?? ''} rules={ready.rules} facts={facts} invoiceLengths={ready.lengths} onClose={() => window.close()} />;
}

export const reviewLink = parseReviewLink(window.location.search);
