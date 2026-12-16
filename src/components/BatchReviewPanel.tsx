/**
 * Review batches: pick a client and a day, open a processed batch in a big window and go through its invoices with
 * the rate con on one side and the BOLs / other documents on the other. What the batch check looks at (amounts,
 * load number, email domains, pickup and delivery, broker) is marked right on the pages.
 */
import { brokerAddresses, formatPhone } from '@/lib/contactFormat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { FloatingWindow } from '@/components/FloatingWindow';
import { businessDay, type DayBatch } from '@/lib/batchMonitor';
import { readBatchInvoice, type ReadPage, type RuleBook } from '@/lib/batchReading';
import { carrierKey, markInvoicePages } from '@/lib/invoiceLength';
import { fetchDayBatches, fetchInvoiceDocuments, searchPortalInvoices, type PortalAccount } from '@/lib/portalUpload';
import { bytesOf, isReadable, isTiff, tiffAsPdf } from '@/lib/readInvoiceDocs';
import { pdfPageText, type PdfPageText } from '@/lib/pdfText';
import { ocrPdfPages, stopOcr } from '@/lib/ocr';
import type { Segment } from '@/lib/rateConRules';
import type { BrokerFact } from '@/lib/brokerKnowledge';
import { brokerKey } from '@/lib/rateConRules';
import { loadBrokerEmails, type SystemDomains } from '@/lib/systemDomains';
import { loadFactorsoftBrokers, type FactorsoftBroker } from '@/lib/brokerFactorsoft';
import { buildHtmlEmailDraft } from '@/lib/emailDraft';
import { useSignature } from '@/components/SignatureRow';
import { createPortal } from 'react-dom';
import { usePopOutWindow } from '@/components/PopOutWindow';
import { defaultRvEmails, rvBodyHtml, rvGroups, rvLoads, rvRouting, rvSubject, type RvLoad } from '@/lib/rateVerification';
import { saveBlob } from '@/lib/portalUpload';
import { useAuth } from '@/contexts/AuthContext';
import { claimIsActive, copyIssuesEmail, issueRows, issuesSubject, type InvoiceReview, type ReviewStatus } from '@/lib/invoiceReviews';
import { loadClaims, loadClientEmail, loadReviews, saveReview, touchClaim, type BatchClaim } from '@/lib/invoiceReviewsDb';
import { mailtoAddresses } from '@/lib/paperworkClientEmail';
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
/** Scanned pages read so far, by invoice, so going back to an invoice does not read them again. */
const ocrCache = new Map<string, Map<string, PdfPageText>>();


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
  const read = base.read.map((p) => (ocr?.has(pageKey(p)) ? { ...p, ...ocr.get(pageKey(p))! } : p));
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
  const found = new Map<string, PdfPageText>();
  for (const file of new Set(wanted.map((p) => p.file))) {
    const doc = loaded.docs.get(file);
    if (!doc || !stillWanted()) continue;
    const numbers = wanted.filter((p) => p.file === file).map((p) => p.page);
    for (const [number, text] of await ocrPdfPages(await doc.getData(), numbers)) found.set(pageKey({ file, page: number }), text);
  }
  if (!stillWanted()) return null;
  ocrCache.set(`${account.id}:${invoice.invoice_key}`, found);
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
function Pane({ pages, docs, terms, shown, start, segments, onMove, jump }: { pages: ReviewPage[]; docs: Map<string, PDFDocumentProxy>; terms: Term[]; shown: Set<MarkKind>; start: Filter; segments: Map<string, Segment[]>; onMove: (key: string, to: PageKind) => void; jump?: { key: string; n: number; kinds?: MarkKind[] } }) {
  const [filter, setFilter] = useState<Filter>(start);
  const [target, setTarget] = useState<{ key: string; n: number; kinds?: MarkKind[] } | null>(null);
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
  const list = pages.filter((p) => inFilter(p.kind, filter));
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
      const mark = el.querySelector(kinds.map((k) => `[data-mark="${k}"]`).join(',')) as HTMLElement | null;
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
          {FILTERS.map(([f, name]) => (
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
function PageStrip({ pages, onJump, marksOpen, onMarks, notice, onPopOut }: { pages: ReviewPage[]; onJump: (page: ReviewPage) => void; marksOpen: boolean; onMarks: () => void; notice: string; onPopOut?: () => void }) {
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
        <button key={page.key} type="button" onClick={() => onJump(page)} title={`${page.file} · page ${page.page}${page.turn ? ' · turned upright automatically' : ''}`} className={`rounded border px-1.5 py-px text-[11px] font-medium hover:bg-accent/10 ${tone(name)}`}>
          {text}{page.turn ? ' ↻' : ''}
        </button>
      ))}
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

/** The system's side and the rate con's side of each check: one thin row, always above the pages. */
function CompareCell({ title, state, system, rateCon, emptySystem = 'none', emptyRc = 'not read', className = '', hint, onFocus }: { title: string; state: Check['state']; system: string; rateCon: string; emptySystem?: string; emptyRc?: string; className?: string; hint?: string; onFocus?: () => void }) {
  const mark = state === 'ok' ? <span className="text-green">✓</span> : state === 'bad' ? <span className="text-red">✗</span> : <span className="text-muted">?</span>;
  const line = (label: string, v: string, empty: string) => (
    <div className="flex min-w-0 items-baseline gap-2">
      <span className="w-[52px] shrink-0 text-[10px] uppercase tracking-wider text-label">{label}</span>
      <span className={`min-w-0 truncate text-[13px] ${v ? 'font-medium text-ink' : 'italic text-muted'}`}>{v || empty}</span>
    </div>
  );
  return (
    <div onClick={onFocus} className={`min-w-0 rounded-md border px-2.5 py-1 ${onFocus ? 'cursor-pointer hover:border-accent' : ''} ${state === 'bad' ? 'border-red ring-1 ring-red/60' : state === 'ok' ? 'border-green ring-1 ring-green/60' : 'border-border'} ${className}`} title={`${title}\nSystem: ${system || emptySystem}\nRC: ${rateCon || emptyRc}${hint ? `\nPress ${hint} (or click) to jump to it on the pages` : ''}`}>
      <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
        {mark} {title}
        {hint && <kbd className="ml-auto rounded border border-border px-1 text-[10px] font-normal text-muted">{hint}</kbd>}
      </div>
      {line('System', system, emptySystem)}
      {line('RC', rateCon, emptyRc)}
    </div>
  );
}

function BrokerDomains({ name, facts, system, onRateCon, checks, onFocus }: { name: string; facts: BrokerFact[]; system: SystemDomains | undefined; onRateCon: string[]; checks: Loaded['checks'] | undefined; onFocus: (kind: MarkKind) => void }) {
  const key = brokerKey(name);
  const confirmed = facts.filter((f) => f.brokerKey === key && f.kind === 'domain' && f.status === 'confirmed').map((f) => f.value.toLowerCase());
  const portal = (system?.domains ?? []).map((d) => d.toLowerCase());
  const list = [...new Set([...confirmed, ...portal])];
  const rcDomains = [...new Set(onRateCon.map((d) => d.toLowerCase()))];
  const domainState: Check['state'] = list.length === 0 || rcDomains.length === 0 ? 'unknown' : rcDomains.some((d) => list.includes(d)) ? 'ok' : 'bad';
  return (
    <div className="grid shrink-0 grid-cols-[2fr_1.6fr_1fr_1fr] gap-1.5 border-b border-border bg-surface px-2 py-1.5">
      <CompareCell title="Domains" hint="4" onFocus={() => onFocus('domain')} state={domainState} system={list.join(', ')} rateCon={rcDomains.join(', ')} emptySystem="none saved" emptyRc="none" />
      <CompareCell title="Carrier" hint="3" onFocus={() => onFocus('carrier')} state={checks?.carrier.state ?? 'unknown'} system={checks?.carrier.system ?? ''} rateCon={checks?.carrier.rateCon ?? ''} />
      <CompareCell title="Rate" hint="2" onFocus={() => onFocus('amount')} state={checks?.rate.state ?? 'unknown'} system={(checks?.rate.system ?? '').replace('billed ', '')} rateCon={checks?.rate.rateCon ?? ''} />
      <CompareCell title="Load #" hint="1" onFocus={() => onFocus('load')} state={checks?.load.state ?? 'unknown'} system={checks?.load.system ?? ''} rateCon={checks?.load.rateCon ?? ''} />
    </div>
  );
}

/** Where a broker's rate verifications go, read from its FactorSoft record. */
function rvPlan(record: FactorsoftBroker | undefined, loads: RvLoad[]) {
  const routing = record ? rvRouting([record.address, ...record.phones, record.notes, record.warning, record.credit?.note ?? '']) : null;
  /** The address named for rate verification, else the broker's own address(es) listed before the archive one. */
  const to = !routing || routing.web ? [] : routing.email ? [routing.email] : record ? defaultRvEmails(record.emails) : [];
  return { routing, to, named: !!routing?.email, groups: routing && to.length ? rvGroups(routing, loads) : [] };
}

/** The rate verification buttons in the top bar: a draft email per load (or one for all) with the loads in a table. */
function RateVerification({ record, loads, accountId, signatureHtml, invoiceNo }: { record: FactorsoftBroker | undefined; loads: RvLoad[]; accountId: number; signatureHtml: string; invoiceNo: string }) {
  const { routing, to, groups } = rvPlan(record, loads);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  useEffect(() => setNote(null), [invoiceNo]);
  if (!routing || routing.web || !groups.length) return null;
  const draft = async (group: RvLoad[]) => {
    // Every load must carry its load number: the ones the batch does not have are looked up in the portal first.
    const g = await Promise.all(
      group.map(async (l) => {
        if (l.load) return l;
        const found = await searchPortalInvoices({ accountId, invoice: l.invoiceNo }).then(({ invoices }) => invoices.find((i) => i.invoiceNo === l.invoiceNo)?.poId?.trim() ?? '').catch(() => '');
        return { ...l, load: found };
      })
    );
    const none = g.filter((l) => !l.load).map((l) => l.invoiceNo);
    if (none.length) {
      setNote({ text: `No load number for Inv# ${none.join(', ')}`, bad: true });
      return;
    }
    const eml = buildHtmlEmailDraft({ to, subject: rvSubject(g), bodyHtml: rvBodyHtml(g), signatureHtml });
    saveBlob(new Blob([eml], { type: 'message/rfc822' }), `RV-${(g[0].load || g[0].invoiceNo).replace(/[^A-Za-z0-9._-]+/g, '_')}${g.length > 1 ? `-and-${g.length - 1}-more` : ''}.eml`);
    setNote({ text: 'Draft saved: open it in Outlook', bad: false });
  };
  const mine = groups.find((g) => g.some((l) => l.invoiceNo === invoiceNo)) ?? groups[0];
  const cls = 'h-7 shrink-0 rounded-md border px-2.5 text-xs';
  return (
    <>
      {note && <span className={`shrink-0 text-[11px] ${note.bad ? 'text-red' : 'text-green'}`}>{note.text}</span>}
      <button type="button" onClick={() => void draft(mine)} className={`${cls} border-border text-ink hover:border-accent`} title={`Draft the rate verification email to ${to.join(', ')} with ${mine.length === 1 ? 'this load' : `${mine.length} loads`} listed. Open it in Outlook, check it and press Send.`}>
        ✉ Verify rate{mine.length > 1 ? `s (${mine.length})` : ''}
      </button>
      {groups.length > 1 && (
        <button type="button" onClick={() => groups.forEach((g, i) => window.setTimeout(() => void draft(g), i * 400))} className={`${cls} border-accent font-semibold text-accent`} title="One draft per load of this broker">
          Verify all {groups.length}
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
  const { routing, to, named } = rvPlan(record, loads);
  const line = (label: string, value: React.ReactNode) => (
    <div className="flex gap-2">
      <span className="w-14 shrink-0 text-muted">{label}</span>
      <span className="min-w-0 flex-1 break-words text-ink">{value}</span>
    </div>
  );
  return (
    <div className="m-2 max-h-[50vh] shrink-0 overflow-y-auto rounded-md border border-border bg-panel p-2 text-[11px]">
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

function ReviewWindow({ account, batch, userEmail, rules, facts, system, records, invoiceLengths, onClose }: { account: PortalAccount; batch: DayBatch; userEmail: string; rules: RuleBook; facts: BrokerFact[]; system: Record<string, SystemDomains>; records: Record<string, FactorsoftBroker>; invoiceLengths: Record<string, number>; onClose: () => void }) {
  const signature = useSignature();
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
  /** Brokers whose rate verification is done on a web page, marked in the list. */
  const webBrokers = useMemo(() => new Set(Object.values(records).filter((r) => rvRouting([r.address, ...r.phones, r.notes, r.warning, r.credit?.note ?? '']).web).map((r) => r.key)), [records]);

  // Invoices are prepared ahead: the current one and the next 5 are downloaded, read, scanned and checked in the background.
  type Slot = { state: 'loading' } | { state: 'ready'; loaded: Loaded } | { state: 'error'; message: string };
  const store = useRef(new Map<number, Slot>());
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
  const markDone = () => {
    decide(invoice.invoice_key, 'good', mine?.note ?? '');
    go(index + 1);
  };
  const toggleHold = () => decide(invoice.invoice_key, mine?.status === 'hold' ? 'good' : 'hold', mine?.note ?? '');
  // The left / right arrows go to the previous / next invoice. Letters are left alone so nothing moves by accident.
  const keys = useRef({ go, index });
  keys.current = { go, index };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === 'arrowleft') keys.current.go(keys.current.index - 1);
      else if (k === 'arrowright') keys.current.go(keys.current.index + 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const held = useMemo(() => issueRows(batch.invoices, reviews), [batch.invoices, reviews]);
  const emailIssues = async () => {
    try {
      await copyIssuesEmail(held);
      setEmailed(true);
      window.setTimeout(() => setEmailed(false), 4000);
      window.location.href = `mailto:${mailtoAddresses(clientEmail)}?subject=${encodeURIComponent(issuesSubject(batch.batch_no))}`;
    } catch {
      window.alert('Could not copy the email. Allow clipboard access and try again.');
    }
  };
  // Pages the person moved to the other side, by invoice and page.
  const [moves, setMoves] = useState<Map<string, PageKind>>(new Map());
  const pages = useMemo(() => (loaded ? loaded.pages.map((p) => ({ ...p, kind: moves.get(`${invoice.invoice_key}|${p.key}`) ?? p.kind })) : []), [loaded, moves, invoice.invoice_key]);
  // A chip was clicked: rate con and invoice pages open on the left, everything else on the right.
  const [marksOpen, setMarksOpen] = useState(false);
  const [jump, setJump] = useState<{ side: 'l' | 'r'; key: string; n: number; kinds?: MarkKind[] } | null>(null);
  const [notice, setNotice] = useState('');
  const cycle = useRef<Record<string, number>>({});
  const jumpTo = (page: ReviewPage) => setJump((j) => ({ side: page.kind === 'rc' || page.kind === 'invoice' ? 'l' : 'r', key: page.key, n: (j?.n ?? 0) + 1 }));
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
    setJump((j) => ({ side: page.kind === 'rc' ? 'l' : 'r', key: page.key, n: (j?.n ?? 0) + 1, kinds }));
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
  const movePage = (key: string, to: PageKind) => setMoves((m) => new Map(m).set(`${invoice.invoice_key}|${key}`, to));
  // Each side starts on its own documents (rate con left, BOL and the rest right), so no page shows on both. This is
  // decided once, when the invoice opens, and never changed afterwards. Only when no rate con could be told from the text
  // does the window wait for the scanned pages to be read first.
  const left: Filter = pages.some((p) => p.kind === 'rc') ? 'rc' : 'all';
  const right: Filter = pages.some((p) => p.kind === 'bol' || p.kind === 'other') ? 'rest' : 'all';

  const last = rows.length - 1;
  const nav = 'flex h-7 w-7 items-center justify-center rounded-md border border-border text-ink hover:border-accent disabled:opacity-30';
  return (
    <FloatingWindow title={`${account.label} · batch ${batch.batch_no}`} storageKey="opsdesk.reviewWindow" onClose={onClose} wide>
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-surface">
          <div className="flex items-baseline justify-between border-b border-border px-3 py-2">
            <span className="text-[10px] font-medium uppercase tracking-widest text-label">Invoices</span>
            <span className="text-[11px] tabular-nums text-muted">{reviewed.size} of {batch.invoices.length} reviewed{held.length > 0 && <span className="text-red"> · {held.length} on hold</span>}</span>
          </div>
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
          <div className="min-h-0 flex-1 overflow-auto">
            {rows.map((row, i) => (
              <button key={row.invoice_key} type="button" onClick={() => go(i)} className={`flex w-full items-center gap-2 border-b border-l-[3px] border-b-border px-3 py-2 text-left ${records[brokerKey(row.customer)]?.credit?.noBuy ? (i === index ? 'border-l-red bg-red/20' : 'border-l-red bg-red/10 hover:bg-red/15') : i === index ? 'border-l-accent bg-accent/10' : 'border-l-transparent hover:bg-accent/5'}`}>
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
                    <span className="text-xs font-semibold tabular-nums text-ink">#{row.invoice_no}</span>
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
                        </>
                      );
                    })()}
                    {webBrokers.has(brokerKey(row.customer)) && <span className="shrink-0 rounded-full border border-accent/50 bg-accent/10 px-1.5 text-[9px] font-semibold text-accent" title="This broker verifies rates on the web">Web</span>}
                    {store.current.get(row.invoice_key)?.state === 'ready' && <span className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-green" title="Ready" />}
                    {store.current.get(row.invoice_key)?.state === 'loading' && <span className="ml-auto h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-yellow" title="Preparing…" />}
                  </span>
                  {row.po?.trim() && <span className="block truncate text-[11px] tabular-nums text-muted">Load {row.po.trim()}</span>}
                </span>
              </button>
            ))}
          </div>
          <BrokerInfo key={brokerKey(invoice.customer)} name={invoice.customer} facts={facts} system={system[brokerKey(invoice.customer)]} onRateCon={loaded?.found.filter((f) => f.kind === 'domain').map((f) => f.text) ?? []} record={records[brokerKey(invoice.customer)]} loads={rvLoads(batch.invoices, invoice.customer, account.label, (k) => reviews.get(k)?.note ?? '')} />
        </aside>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
            <div className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className="text-sm font-semibold tabular-nums text-ink">#{invoice.invoice_no}</span>
              <span className="text-sm font-semibold tabular-nums text-ink">{money(invoice.amount)}</span>
              <span className="truncate text-xs text-muted">{invoice.customer} · {index + 1}/{batch.invoices.length}</span>
              {(() => {
                const rec = records[brokerKey(invoice.customer)];
                return (
                  <>
                    {rec?.credit?.noBuy && <span className="shrink-0 self-center rounded bg-red px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-white" title={rec.credit.noBuy}>No buy</span>}
                    {rec?.warning && <span className="min-w-0 shrink self-center truncate rounded border border-yellow bg-yellow/15 px-2 py-0.5 text-xs font-semibold text-yellow" title={rec.warning}>⚠ {rec.warning}</span>}
                  </>
                );
              })()}
            </div>
            <RateVerification record={records[brokerKey(invoice.customer)]} loads={rvLoads(batch.invoices, invoice.customer, account.label, (k) => reviews.get(k)?.note ?? '')} accountId={account.id} signatureHtml={signature.html} invoiceNo={invoice.invoice_no} />
            {held.length > 0 && (
              <button type="button" className="h-7 rounded-md border border-border px-2.5 text-xs text-ink hover:border-accent" onClick={() => void emailIssues()} title="Copy the issues as a table and open an email to the client to paste it into">
                {emailed ? 'Copied: paste it in the email' : `Email issues (${held.length})`}
              </button>
            )}
            <button type="button" className={`h-7 rounded-md border px-2.5 text-xs ${mine?.status === 'hold' ? 'border-red bg-red/10 text-red' : 'border-border text-ink hover:border-red'}`} onClick={toggleHold} title="Put this invoice on hold: something is wrong with it">
              {mine?.status === 'hold' ? 'On hold ✕' : 'Hold'}
            </button>
            <button type="button" className={nav} disabled={index === 0} onClick={() => go(index - 1)} title="Previous invoice (←)">←</button>
            <button type="button" className={nav} disabled={index === last} onClick={() => go(index + 1)} title="Next invoice (→)">→</button>
            <button type="button" className="h-7 rounded-md bg-accent px-2.5 text-xs font-semibold text-white hover:opacity-90" onClick={markDone}>
              ✓ Reviewed{index < last ? ' & next' : ''}
            </button>
          </div>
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
                placeholder="What is wrong? Goes in the email to the client. Press Enter when done, then ← / → to move."
                value={mine.note}
                onChange={(e) => decide(invoice.invoice_key, 'hold', e.target.value, 700)}
                onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && e.currentTarget.blur()}
              />
              {mine.by && <span className="shrink-0 text-[10px] text-muted">{mine.by}</span>}
            </div>
          )}
          <BrokerDomains name={invoice.customer} facts={facts} system={system[brokerKey(invoice.customer)]} onRateCon={loaded?.found.filter((f) => f.kind === 'domain').map((f) => f.text) ?? []} checks={loaded?.checks} onFocus={focusMark} />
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
          {loaded?.note && !(loaded.scanning > 0 && !pages.some((p) => p.kind === 'rc')) && <p className="shrink-0 border-b border-border px-3 py-1 text-[11px] text-yellow">{loaded.note}</p>}
          {error ? (
            <p className="p-6 text-sm text-red">{error}</p>
          ) : !loaded ? (
            <p className="p-6 text-sm text-muted">Downloading the documents…</p>
          ) : loaded.scanning > 0 && !pages.some((p) => p.kind === 'rc') ? (
            <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-muted">
              <div>
                <div className="mb-2 text-ink">Reading {loaded.scanning} scanned page{loaded.scanning === 1 ? '' : 's'}…</div>
                The documents are sorted into rate con and BOL once, so nothing moves around afterwards.
                <br />
                Invoices ahead of this one are prepared in the background.
              </div>
            </div>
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
                    <PageStrip pages={pages} onJump={jumpTo} marksOpen={marksOpen} onMarks={() => setMarksOpen((o) => !o)} notice={notice} onPopOut={pop.container ? undefined : () => setPopBlocked(!pop.open(`Paperwork · ${account.label} · #${invoice.invoice_no}`))} />
                    <div className="flex min-h-0 flex-1 divide-x divide-border">
                <Pane key={`l${invoice.invoice_key}`} pages={pages} docs={loaded.docs} terms={loaded.terms} shown={shown} start={left} segments={loaded.segments} onMove={movePage} jump={jump?.side === 'l' ? jump : undefined} />
                <Pane key={`r${invoice.invoice_key}`} pages={pages} docs={loaded.docs} terms={loaded.terms} shown={shown} start={right} segments={loaded.segments} onMove={movePage} jump={jump?.side === 'r' ? jump : undefined} />
                    </div>
                  </>
                );
                return pop.container ? createPortal(paperwork, pop.container) : paperwork;
              })()}
            </>
          )}
        </div>
      </div>
    </FloatingWindow>
  );
}

export function BatchReviewPanel({ accounts, rules, facts, invoiceLengths }: { accounts: PortalAccount[]; rules: RuleBook; facts: BrokerFact[]; invoiceLengths: Record<string, number> }) {
  const [system, setSystem] = useState<Record<string, SystemDomains>>({});
  const [records, setRecords] = useState<Record<string, FactorsoftBroker>>({});
  useEffect(() => {
    void loadBrokerEmails().then(setSystem).catch(() => {});
    // Everything FactorSoft holds for each broker, shown under the invoice list.
    void loadFactorsoftBrokers().then((list) => setRecords(Object.fromEntries(list.map((r) => [r.key, r])))).catch(() => {});
  }, []);
  const [accountId, setAccountId] = useState<number>(accounts[0]?.id ?? 0);
  const [day, setDay] = useState(() => businessDay(new Date()));
  const [batches, setBatches] = useState<DayBatch[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ account: PortalAccount; batch: DayBatch } | null>(null);
  const account = accounts.find((a) => a.id === accountId);
  const { user } = useAuth();
  const userEmail = user?.email ?? '';
  // Who is on each batch and what is on hold, shown in the table and refreshed whenever a review window closes.
  const [claims, setClaims] = useState<Map<number, BatchClaim>>(new Map());
  const [holds, setHolds] = useState<Map<number, InvoiceReview>>(new Map());
  const [emailedBatch, setEmailedBatch] = useState<number | null>(null);
  const status = useCallback(async (list: DayBatch[], accountKey: number) => {
    const keys = list.map((b) => b.trans_key);
    try {
      const [c, h] = await Promise.all([loadClaims(accountKey, keys), loadReviews(accountKey, keys)]);
      setClaims(c);
      setHolds(h);
    } catch {
      // The table still works without them.
    }
  }, []);
  useEffect(() => {
    if (batches && account && !open) void status(batches, account.id);
  }, [batches, account, open, status]);
  const emailBatchIssues = async (b: DayBatch) => {
    if (!account) return;
    try {
      await copyIssuesEmail(issueRows(b.invoices, holds));
      setEmailedBatch(b.trans_key);
      window.setTimeout(() => setEmailedBatch(null), 4000);
      const to = account.client_id != null ? await loadClientEmail(account.client_id).catch(() => '') : '';
      window.location.href = `mailto:${mailtoAddresses(to)}?subject=${encodeURIComponent(issuesSubject(b.batch_no))}`;
    } catch {
      window.alert('Could not copy the email. Allow clipboard access and try again.');
    }
  };

  const load = async () => {
    if (!account) return;
    setLoading(true);
    setError(null);
    setBatches(null);
    try {
      setBatches(await fetchDayBatches(account.id, day));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the batches');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="panel-surface flex flex-wrap items-end gap-3 p-3">
        <div>
          <label className={labelClass}>Client</label>
          <select className={inputClass} value={accountId} onChange={(e) => { setAccountId(Number(e.target.value)); setBatches(null); }}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelClass}>Day</label>
          <input type="date" className={inputClass} value={day} onChange={(e) => { setDay(e.target.value); setBatches(null); }} />
        </div>
        <button type="button" className="bg-accent px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50" disabled={loading || !account} onClick={() => void load()}>
          {loading ? 'Loading…' : 'Load batches'}
        </button>
        <p className="text-[11px] text-muted">Opens a batch in a split window: rate con on one side, BOLs and other documents on the other, with what the check found marked on the pages.</p>
      </div>
      {error && <p className="border border-border px-3 py-2 text-sm text-red">{error}</p>}
      {batches && (
        <div className="panel-surface">
          {batches.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-muted">No batches on this day.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-[10px] uppercase tracking-widest text-label">
                  <th className="px-4 py-2">Batch</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2">Invoices</th>
                  <th className="px-4 py-2">Amount</th>
                  <th className="px-4 py-2">On hold</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.trans_key} className="border-b border-border last:border-b-0">
                    <td className="px-4 py-2 font-semibold tabular-nums text-ink">
                      #{b.batch_no}
                      {claims.get(b.trans_key)?.email && (
                        <div className={`text-[11px] font-normal ${claimIsActive(claims.get(b.trans_key)!.at) ? 'text-ink' : 'text-muted'}`} title={claimIsActive(claims.get(b.trans_key)!.at) ? 'Working on it now' : 'Last worked on by'}>
                          {claimIsActive(claims.get(b.trans_key)!.at) ? '● ' : ''}{claims.get(b.trans_key)!.email}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2 text-muted">{b.status}</td>
                    <td className="px-4 py-2 tabular-nums">{b.invoice_count}</td>
                    <td className="px-4 py-2 tabular-nums">{money(b.check_amount)}</td>
                    <td className="px-4 py-2">
                      {(() => {
                        const n = issueRows(b.invoices, holds).length;
                        return n > 0 ? (
                          <button type="button" className="text-xs text-red hover:underline" onClick={() => void emailBatchIssues(b)} title="Copy the issues and open an email to the client">
                            {emailedBatch === b.trans_key ? 'Copied: paste it in the email' : `${n} on hold · Email issues`}
                          </button>
                        ) : (
                          <span className="text-muted">-</span>
                        );
                      })()}
                    </td>
                    <td className="px-4 py-2 text-right">
                      <button type="button" className={buttonClass} disabled={b.invoices.length === 0 || !account} onClick={() => account && setOpen({ account, batch: b })}>
                        Review
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      {open && <ReviewWindow account={open.account} batch={open.batch} userEmail={userEmail} rules={rules} facts={facts} system={system} records={records} invoiceLengths={invoiceLengths} onClose={() => setOpen(null)} />}
    </div>
  );
}
