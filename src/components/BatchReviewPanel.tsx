/**
 * Review batches: pick a client and a day, open a processed batch in a big window and go through its invoices with
 * the rate con on one side and the BOLs / other documents on the other. What the batch check looks at (amounts,
 * load number, email domains, pickup and delivery, broker) is marked right on the pages.
 */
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
import { loadSystemDomains, type SystemDomains } from '@/lib/systemDomains';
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
  rate = withSides(rate, `billed ${money(invoice.amount)}`, rc?.amount != null ? money(rc.amount) : null);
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
  return { pages: pages.map((p, i) => ({ key: pageKey(p), file: p.file, page: p.page, kind: kinds[i], scan: !p.lines.some((l) => l.trim() !== '') })), docs, terms, found, note, segments, scanning, base, checks: { rate, load, carrier } };
}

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
        docs.set(file.file_name, await pdfjs.getDocument({ data: bytes.slice() }).promise);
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

function PageView({ doc, number, width, rotation, terms, shown, segments, pageId, moves }: { doc: PDFDocumentProxy; number: number; width: number; rotation: number; terms: Term[]; shown: Set<MarkKind>; segments?: Segment[]; pageId: string; moves?: [string, () => void][] }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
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
        const turn = (((page.rotate + rotation) % 360) + 360) % 360;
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
  }, [near, doc, number, width, rotation, terms, segments]);

  return (
    <div ref={holder} data-page={pageId} className="group relative mx-auto mb-2 bg-white shadow" style={{ width, height }}>
      {moves && (
        <div className="absolute right-1 top-1 z-10 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100">
          {moves.map(([label, run]) => (
            <button key={label} type="button" onClick={run} className="rounded bg-black/70 px-2 py-0.5 text-[10px] text-white">
              {label}
            </button>
          ))}
        </div>
      )}
      <canvas ref={canvas} style={{ width, height }} className="block" />
      {boxes
        .filter((b) => shown.has(b.kind))
        .map((b, i) => (
          <div key={i} className="pointer-events-none absolute rounded-sm" style={{ left: b.left, top: b.top, width: b.width, height: b.height, background: MARKS[b.kind].color, mixBlendMode: 'multiply', outline: `1px solid ${MARKS[b.kind].color}` }} title={MARKS[b.kind].label} />
        ))}
    </div>
  );
}

type Filter = PageKind | 'all' | 'rest';
const FILTERS: [Filter, string][] = [['rc', 'Rate con'], ['rest', 'BOL & unsure'], ['invoice', 'Invoice'], ['all', 'All']];
const inFilter = (kind: PageKind, f: Filter) => (f === 'all' ? true : f === 'rest' ? kind === 'bol' || kind === 'other' : kind === f);

/** One side of the split: what it shows, zoom and turn, and the pages. */
function Pane({ pages, docs, terms, shown, start, segments, onMove, jump }: { pages: ReviewPage[]; docs: Map<string, PDFDocumentProxy>; terms: Term[]; shown: Set<MarkKind>; start: Filter; segments: Map<string, Segment[]>; onMove: (key: string, to: PageKind) => void; jump?: { key: string; n: number } }) {
  const [filter, setFilter] = useState<Filter>(start);
  const [target, setTarget] = useState<{ key: string; n: number } | null>(null);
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
    if (el) node.scrollTo({ top: el.getBoundingClientRect().top - node.getBoundingClientRect().top + node.scrollTop - 8, behavior: 'smooth' });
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
              <PageView key={p.key} doc={doc} number={p.page} width={width} rotation={rotation} terms={p.kind === 'invoice' ? NO_TERMS : terms} shown={shown} segments={segments.get(p.key)} pageId={p.key} moves={moves} />
            ) : null;
          })
        )}
      </div>
    </div>
  );
}

/** One chip per page of the packet (RC 1, BOL 1, ? 3, Scan 4): click to jump to that page, so nothing has to be scrolled to or filtered away. */
function PageStrip({ pages, onJump, marksOpen, onMarks }: { pages: ReviewPage[]; onJump: (page: ReviewPage) => void; marksOpen: boolean; onMarks: () => void }) {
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
        <button key={page.key} type="button" onClick={() => onJump(page)} title={`${page.file} · page ${page.page}`} className={`rounded border px-1.5 py-px text-[11px] font-medium hover:bg-accent/10 ${tone(name)}`}>
          {text}
        </button>
      ))}
      {noBol && <span className="ml-1 text-[11px] text-muted">No BOL recognised: check ? and Scan</span>}
      <button type="button" onClick={onMarks} className="ml-auto rounded border border-border px-1.5 py-px text-[11px] text-muted hover:text-ink" title="Show or hide the colour key for the marks on the pages">
        Marks {marksOpen ? '▴' : '▾'}
      </button>
    </div>
  );
}

/** The system's side and the rate con's side of each check: one thin row, always above the pages. */
function CompareCell({ title, state, system, rateCon, emptySystem = 'none', emptyRc = 'not read', className = '' }: { title: string; state: Check['state']; system: string; rateCon: string; emptySystem?: string; emptyRc?: string; className?: string }) {
  const mark = state === 'ok' ? <span className="text-green">✓</span> : state === 'bad' ? <span className="text-red">✗</span> : <span className="text-muted">?</span>;
  const line = (label: string, v: string, empty: string) => (
    <div className="flex min-w-0 items-baseline gap-2">
      <span className="w-[52px] shrink-0 text-[10px] uppercase tracking-wider text-label">{label}</span>
      <span className={`min-w-0 truncate text-[13px] ${v ? 'font-medium text-ink' : 'italic text-muted'}`}>{v || empty}</span>
    </div>
  );
  return (
    <div className={`min-w-0 rounded-md border px-2.5 py-1 ${state === 'bad' ? 'border-red/70' : 'border-border'} ${className}`} title={`${title}\nSystem: ${system || emptySystem}\nRate con: ${rateCon || emptyRc}`}>
      <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
        {mark} {title}
      </div>
      {line('System', system, emptySystem)}
      {line('Rate con', rateCon, emptyRc)}
    </div>
  );
}

function BrokerDomains({ name, facts, system, onRateCon, checks }: { name: string; facts: BrokerFact[]; system: SystemDomains | undefined; onRateCon: string[]; checks: Loaded['checks'] | undefined }) {
  const key = brokerKey(name);
  const confirmed = facts.filter((f) => f.brokerKey === key && f.kind === 'domain' && f.status === 'confirmed').map((f) => f.value.toLowerCase());
  const portal = (system?.domains ?? []).map((d) => d.toLowerCase());
  const list = [...new Set([...confirmed, ...portal])];
  const rcDomains = [...new Set(onRateCon.map((d) => d.toLowerCase()))];
  const domainState: Check['state'] = list.length === 0 || rcDomains.length === 0 ? 'unknown' : rcDomains.some((d) => list.includes(d)) ? 'ok' : 'bad';
  return (
    <div className="grid shrink-0 grid-cols-[2fr_1.6fr_1fr_1fr] gap-1.5 border-b border-border bg-surface px-2 py-1.5">
      <CompareCell title="Domains" state={domainState} system={list.join(', ')} rateCon={rcDomains.join(', ')} emptySystem="none saved" emptyRc="none" />
      <CompareCell title="Carrier" state={checks?.carrier.state ?? 'unknown'} system={checks?.carrier.system ?? ''} rateCon={checks?.carrier.rateCon ?? ''} />
      <CompareCell title="Rate" state={checks?.rate.state ?? 'unknown'} system={(checks?.rate.system ?? '').replace('billed ', '')} rateCon={checks?.rate.rateCon ?? ''} />
      <CompareCell title="Load #" state={checks?.load.state ?? 'unknown'} system={checks?.load.system ?? ''} rateCon={checks?.load.rateCon ?? ''} />
    </div>
  );
}

/** Everything saved for one broker, as a compact dropdown: the portal's addresses, the domains and load formats learned. */
function BrokerInfo({ name, facts, system }: { name: string; facts: BrokerFact[]; system: SystemDomains | undefined }) {
  const key = brokerKey(name);
  const mine = facts.filter((f) => f.brokerKey === key);
  const domains = mine.filter((f) => f.kind === 'domain').sort((a, b) => Number(b.status === 'confirmed') - Number(a.status === 'confirmed') || b.invoices - a.invoices);
  const formats = mine.filter((f) => f.kind === 'load_format').sort((a, b) => Number(b.status === 'confirmed') - Number(a.status === 'confirmed'));
  const [all, setAll] = useState(false);
  const shownDomains = all ? domains : domains.filter((f) => f.status === 'confirmed').concat(domains.filter((f) => f.status !== 'confirmed').slice(0, 3));
  const tone = (status: string) => (status === 'confirmed' ? 'border-green text-green' : status === 'rejected' ? 'border-red text-red' : 'border-border text-muted');
  const group = 'mb-1 text-[10px] font-medium uppercase tracking-widest text-label';
  return (
    <div className="max-h-[45%] shrink-0 overflow-auto border-t border-border bg-surface p-3 text-xs">
      <div className="mb-2 min-w-0 truncate text-[13px] font-semibold text-ink" title={name}>{name}</div>
      <div className="mb-2.5">
        <div className={group}>In the portal</div>
        {system?.emails.length ? <div className="truncate text-ink">{system.emails.join(', ')}</div> : <div className="text-muted">{system ? 'No email in the portal.' : 'Not looked up yet.'}</div>}
      </div>
      <div className="mb-2.5">
        <div className={group}>Domains learned</div>
        {domains.length ? (
          <div className="flex flex-wrap gap-1">
            {shownDomains.map((f) => (
              <span key={f.value} className={`rounded-full border px-2 py-0.5 ${tone(f.status)}`} title={`${f.status}${f.auto ? ' (auto)' : ''} · ${f.invoices} invoices · ${f.batches} batches`}>
                {f.value}
              </span>
            ))}
            {domains.length > shownDomains.length && (
              <button type="button" onClick={() => setAll(true)} className="px-1 text-accent hover:underline">+{domains.length - shownDomains.length} more</button>
            )}
          </div>
        ) : (
          <div className="text-muted">None yet.</div>
        )}
      </div>
      <div>
        <div className={group}>Load number formats</div>
        {formats.length ? (
          <div className="flex flex-wrap gap-1">
            {formats.map((f) => (
              <span key={f.value} className={`rounded-full border px-2 py-0.5 font-mono ${tone(f.status)}`} title={`${f.status}${f.example ? ' · e.g. ' + f.example : ''}`}>
                {f.value}
              </span>
            ))}
          </div>
        ) : (
          <div className="text-muted">None yet.</div>
        )}
      </div>
      <p className="mt-2 text-[10px] text-muted">Green: confirmed. Hover a tag for counts.</p>
    </div>
  );
}

function ReviewWindow({ account, batch, rules, facts, system, invoiceLengths, onClose }: { account: PortalAccount; batch: DayBatch; rules: RuleBook; facts: BrokerFact[]; system: Record<string, SystemDomains>; invoiceLengths: Record<string, number>; onClose: () => void }) {
  const [sort, setSort] = useState<{ by: SortBy; desc: boolean }>({ by: 'debtor', desc: false });
  const rows = useMemo(() => sortInvoices(batch.invoices, sort.by, sort.desc), [batch.invoices, sort]);
  const [current, setCurrent] = useState(() => sortInvoices(batch.invoices, 'debtor', false)[0]?.invoice_key);
  const index = Math.max(0, rows.findIndex((r) => r.invoice_key === current));
  const [reviewed, setReviewed] = useState<Set<number>>(new Set());
  const [shown, setShown] = useState<Set<MarkKind>>(new Set(Object.keys(MARKS) as MarkKind[]));
  const invoice = rows[index];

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
    return loadInvoice(latest.current.account, inv, latest.current.rules, latest.current.invoiceLengths)
      .then((result) => {
        if (closed.current || !wanted.current.has(key)) {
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
      void stopOcr();
      for (const slot of map.values()) if (slot.state === 'ready') letGo(slot.loaded);
      map.clear();
    };
  }, []);

  useEffect(() => {
    currentKey.current = invoice.invoice_key;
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
  }, [invoice.invoice_key, rows]);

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
  const markDone = () => {
    setReviewed((s) => new Set(s).add(invoice.invoice_key));
    go(index + 1);
  };
  // Pages the person moved to the other side, by invoice and page.
  const [moves, setMoves] = useState<Map<string, PageKind>>(new Map());
  const pages = useMemo(() => (loaded ? loaded.pages.map((p) => ({ ...p, kind: moves.get(`${invoice.invoice_key}|${p.key}`) ?? p.kind })) : []), [loaded, moves, invoice.invoice_key]);
  // A chip was clicked: rate con and invoice pages open on the left, everything else on the right.
  const [marksOpen, setMarksOpen] = useState(false);
  const [jump, setJump] = useState<{ side: 'l' | 'r'; key: string; n: number } | null>(null);
  const jumpTo = (page: ReviewPage) => setJump((j) => ({ side: page.kind === 'rc' || page.kind === 'invoice' ? 'l' : 'r', key: page.key, n: (j?.n ?? 0) + 1 }));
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
            <span className="text-[11px] tabular-nums text-muted">{reviewed.size} of {batch.invoices.length} reviewed</span>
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
              <button key={row.invoice_key} type="button" onClick={() => go(i)} className={`flex w-full items-center gap-2 border-b border-l-[3px] border-b-border px-3 py-2 text-left ${i === index ? 'border-l-accent bg-accent/10' : 'border-l-transparent hover:bg-accent/5'}`}>
                <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] ${reviewed.has(row.invoice_key) ? 'bg-green text-white' : 'border border-border text-transparent'}`}>✓</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-semibold tabular-nums text-ink">#{row.invoice_no}</span>
                    <span className="text-xs tabular-nums text-ink">{money(row.amount)}</span>
                  </span>
                  <span className="flex items-center gap-1.5 text-[11px] text-muted">
                    <span className="truncate">{row.customer}</span>
                    {store.current.get(row.invoice_key)?.state === 'ready' && <span className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-green" title="Ready" />}
                    {store.current.get(row.invoice_key)?.state === 'loading' && <span className="ml-auto h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-yellow" title="Preparing…" />}
                  </span>
                  {row.po?.trim() && <span className="block truncate text-[11px] tabular-nums text-muted">Load {row.po.trim()}</span>}
                </span>
              </button>
            ))}
          </div>
          <BrokerInfo key={brokerKey(invoice.customer)} name={invoice.customer} facts={facts} system={system[brokerKey(invoice.customer)]} />
        </aside>
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
            <div className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className="text-sm font-semibold tabular-nums text-ink">#{invoice.invoice_no}</span>
              <span className="text-sm font-semibold tabular-nums text-ink">{money(invoice.amount)}</span>
              <span className="truncate text-xs text-muted">{invoice.customer} · {index + 1}/{batch.invoices.length}</span>
            </div>
            <button type="button" className={nav} disabled={index === 0} onClick={() => go(index - 1)} title="Previous invoice">←</button>
            <button type="button" className={nav} disabled={index === last} onClick={() => go(index + 1)} title="Next invoice">→</button>
            <button type="button" className="h-7 rounded-md bg-accent px-2.5 text-xs font-semibold text-white hover:opacity-90" onClick={markDone}>
              ✓ Reviewed{index < last ? ' & next' : ''}
            </button>
          </div>
          <BrokerDomains name={invoice.customer} facts={facts} system={system[brokerKey(invoice.customer)]} onRateCon={loaded?.found.filter((f) => f.kind === 'domain').map((f) => f.text) ?? []} checks={loaded?.checks} />
          {loaded && marksOpen && (
            <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border bg-surface px-2 py-1" title="Click a tag to hide or show its marks on the pages">
              {loaded.found.map((f, i) => (
                <button key={i} type="button" onClick={() => toggle(f.kind)} title={shown.has(f.kind) ? `Hide ${MARKS[f.kind].label}` : `Show ${MARKS[f.kind].label}`} className={`flex items-center gap-1 rounded-full border border-border px-2 py-px text-[10px] text-ink hover:border-accent ${shown.has(f.kind) ? '' : 'opacity-40'}`}>
                  <span className="h-2 w-2 rounded-full" style={{ background: MARKS[f.kind].color, outline: '1px solid rgba(100,116,139,0.35)' }} />
                  {f.text}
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
              <PageStrip pages={pages} onJump={jumpTo} marksOpen={marksOpen} onMarks={() => setMarksOpen((o) => !o)} />
              <div className="flex min-h-0 flex-1 divide-x divide-border">
                <Pane key={`l${invoice.invoice_key}`} pages={pages} docs={loaded.docs} terms={loaded.terms} shown={shown} start={left} segments={loaded.segments} onMove={movePage} jump={jump?.side === 'l' ? jump : undefined} />
                <Pane key={`r${invoice.invoice_key}`} pages={pages} docs={loaded.docs} terms={loaded.terms} shown={shown} start={right} segments={loaded.segments} onMove={movePage} jump={jump?.side === 'r' ? jump : undefined} />
              </div>
            </>
          )}
        </div>
      </div>
    </FloatingWindow>
  );
}

export function BatchReviewPanel({ accounts, rules, facts, invoiceLengths }: { accounts: PortalAccount[]; rules: RuleBook; facts: BrokerFact[]; invoiceLengths: Record<string, number> }) {
  const [system, setSystem] = useState<Record<string, SystemDomains>>({});
  useEffect(() => {
    void loadSystemDomains().then(setSystem).catch(() => {});
  }, []);
  const [accountId, setAccountId] = useState<number>(accounts[0]?.id ?? 0);
  const [day, setDay] = useState(() => businessDay(new Date()));
  const [batches, setBatches] = useState<DayBatch[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ account: PortalAccount; batch: DayBatch } | null>(null);
  const account = accounts.find((a) => a.id === accountId);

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
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.trans_key} className="border-b border-border last:border-b-0">
                    <td className="px-4 py-2 font-semibold tabular-nums text-ink">#{b.batch_no}</td>
                    <td className="px-4 py-2 text-muted">{b.status}</td>
                    <td className="px-4 py-2 tabular-nums">{b.invoice_count}</td>
                    <td className="px-4 py-2 tabular-nums">{money(b.check_amount)}</td>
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
      {open && <ReviewWindow account={open.account} batch={open.batch} rules={rules} facts={facts} system={system} invoiceLengths={invoiceLengths} onClose={() => setOpen(null)} />}
    </div>
  );
}
