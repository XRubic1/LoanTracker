import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { PopupWindow } from '@/components/PopupWindow';
import { BoxMarker, LogoMarker, LogoPanel, useLogoMarking } from '@/components/TeachLogo';
import { PageLabelPicker, StopList } from '@/components/StopList';
import { labelOf, labelPages, LABEL_NAME, type LabelExample, type PageLabel } from '@/lib/pageLabels';
import { saveLabelExample } from '@/lib/pageLabelsDb';
import {
  brokerDomainGuess,
  findSpots,
  foundInText,
  shownPages,
  type ReadPage,
  type Reading,
  type RuleBook,
} from '@/lib/batchReading';
import {
  applyRule,
  brokerKey,
  combineRule,
  excludedValues,
  FIELD_NAMES,
  placesOf,
  readValue,
  teachRule,
  type Rule,
  type RuleField,
  type Segment,
} from '@/lib/rateConRules';
import type { BrokerLogo } from '@/lib/logoMatch';
import { MOST_INVOICE_PAGES } from '@/lib/invoiceLength';
import { inReadingOrder, type Stop } from '@/lib/rateCon';
import { forgetRule, saveRule } from '@/lib/rateConRulesDb';
import { rasterizePdf } from '@/lib/rasterizePdf';
import {
  cityLineBelow,
  isCityLine,
  rowsOf,
  segmentsInArea,
  stopCityLine,
  stopSegments,
  stopsInArea,
  type Area,
} from '@/lib/stopDetails';

/** The order the steps are taken in. */
const FIELDS: RuleField[] = ['load', 'amount', 'broker', 'carrier', 'pickup', 'delivery', 'domain'];

const FIT_KEY = 'opsdesk.teachFit';
type Fit = 'page' | 'width';
const storedFit = (): Fit => {
  try {
    return window.localStorage.getItem(FIT_KEY) === 'width' ? 'width' : 'page';
  } catch {
    return 'page';
  }
};

/** An area marked on one of the pages, with the stops it holds. */
interface MarkedArea {
  page: number;
  box: Area;
}

const shown = (field: RuleField, value: string) =>
  field === 'amount' ? Number(value).toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : value;

/** What the invoice currently reads for a field, as shown to the person. */
function currentValue(field: RuleField, reading: Reading | undefined, broker: string): string {
  const rateCon = reading?.rateCon;
  if (!rateCon) return '';
  if (field === 'amount') return rateCon.amount == null ? '' : shown('amount', String(rateCon.amount));
  if (field === 'pickup' || field === 'delivery') {
    return rateCon.stops
      .filter((s) => s.type === field)
      .map((s) => `${s.place} ${s.zip}`.trim())
      .join(' · ');
  }
  if (field === 'domain') return brokerDomainGuess(reading, broker).join(', ');
  return rateCon[field] ?? '';
}

/**
 * Teach where a broker puts each value, one field after another. What was read is already marked; if it is
 * right, move on. If not, click the correct text: it is saved at once and the next field comes up.
 */
export function TeachModal({
  broker,
  carrier,
  invoicePages,
  onInvoicePages,
  portalLoad,
  billedAmount,
  invoiceNo,
  pages,
  reading,
  rules,
  loadFile,
  onChanged,
  logos,
  onLogosChanged,
  labelExamples,
  onLabelsChanged,
  popup,
  onClose,
}: {
  broker: string;
  carrier: string;
  /** Pages in this carrier's own invoice, and a way to change it. */
  invoicePages: number;
  onInvoicePages: (pages: number) => Promise<void>;
  /** The load number as the portal has it; empty when unknown. */
  portalLoad: string;
  /** What the invoice was billed for, to look for on the rate con when no amount was read. */
  billedAmount?: number;
  invoiceNo: string;
  pages: ReadPage[];
  /** What this invoice reads as now; undefined when nothing was found. */
  reading: Reading | undefined;
  rules: RuleBook;
  /** The bytes of one of the invoice's files, to draw its pages. */
  loadFile: (name: string) => Promise<Uint8Array>;
  /** Called after a rule was saved or removed. */
  onChanged: () => Promise<void>;
  /** This broker's saved logos. */
  logos: BrokerLogo[];
  onLogosChanged: () => Promise<void>;
  /** Pages people labelled before, and a way to reload them after another is labelled. */
  labelExamples: LabelExample[];
  onLabelsChanged: () => Promise<void>;
  /** The browser window to teach in, from `openPopup`; null when the browser blocked it. */
  popup: Window | null;
  onClose: () => void;
}) {
  const candidates = useMemo(() => shownPages(pages), [pages]);
  const [step, setStep] = useState(0);
  const [index, setIndex] = useState(0);
  const [image, setImage] = useState<{ key: string; url: string; ratio: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  /** The last save, so a wrong click can be taken back. */
  const [last, setLast] = useState<{ field: RuleField; previous: Rule | undefined } | null>(null);
  /** Places that would read something other than what was clicked, waiting for a decision. */
  const [doubt, setDoubt] = useState<{ places: Rule[]; reads: string | null; several: boolean } | null>(null);
  /** Texts being collected, from any page; saved together only when Save is pressed. */
  const [picks, setPicks] = useState<{ segment: Segment; page: number }[]>([]);
  const drawn = useRef(new Map<string, { key: string; url: string; ratio: number }>());
  const loader = useRef(loadFile);
  loader.current = loadFile;
  const scroller = useRef<HTMLDivElement | null>(null);
  /** The page is shown whole, or as wide as the window with the rest scrolled to. */
  const [fit, setFit] = useState<Fit>(storedFit);
  /** The room the page has, measured in whichever window it is drawn in. */
  const [holder, setHolder] = useState<HTMLDivElement | null>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const holderRef = useCallback((el: HTMLDivElement | null) => {
    scroller.current = el;
    setHolder(el);
  }, []);
  /** Selecting an area that holds stops: the box being drawn, and those kept to save together. */
  const [selecting, setSelecting] = useState(false);
  const [areaBox, setAreaBox] = useState<Area | null>(null);
  const [areas, setAreas] = useState<MarkedArea[]>([]);
  const areaPicture = useRef<HTMLImageElement | null>(null);

  const done = step >= FIELDS.length;
  const field = FIELDS[Math.min(step, FIELDS.length - 1)];
  const saved = rules[brokerKey(broker)] ?? {};
  /** A value found in the text only, as the batch view shows it. */
  const mentioned = done ? '' : foundInText(field, reading, { load: portalLoad, broker, carrier, amount: billedAmount });
  const spots = useMemo(
    () => (done ? [] : findSpots(field, reading, candidates, broker, mentioned)),
    [done, field, reading, candidates, broker, mentioned]
  );
  /** Everything the saved places read on these pages, so earlier choices stay marked. */
  const remembered = useMemo(() => {
    const values = done
      ? []
      : placesOf(saved[field]).flatMap((place) => {
          const found = applyRule(field, place, candidates);
          return found ? found.split(field === 'domain' ? ',' : ' | ') : [];
        });
    return new Set(
      candidates.flatMap((c) =>
        c.segments.filter((s) => {
          const here = readValue(field, s.text)?.value;
          return here != null && values.includes(here);
        })
      )
    );
    // `saved` is rebuilt on every render; the rules it comes from are what change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done, field, rules, candidates]);
  const isStop = !done && (field === 'pickup' || field === 'delivery');
  /** The stops of the field being taught, and the text on the pages that makes them up. */
  const stops = useMemo(
    () => (isStop ? (reading?.rateCon.stops.filter((s) => s.type === field) ?? []) : []),
    [isStop, field, reading]
  );
  const stopMarks = useMemo(() => stopSegments(stops, candidates), [stops, candidates]);
  const page = candidates[index];
  const pageLabels = useMemo(() => labelPages(pages, { examples: labelExamples, broker }), [pages, labelExamples, broker]);
  const shownLabel = page ? labelOf(pageLabels, page.file, page.page) : undefined;
  /** The person says what this page is; pages with the same headings and field labels get it from then on. */
  const relabel = async (label: PageLabel) => {
    const source = pages.find((p) => p.file === page?.file && p.page === page?.page);
    if (!source) return;
    setSaving(true);
    try {
      const learned = await saveLabelExample(broker, label, source.lines);
      await onLabelsChanged();
      setMessage(
        learned
          ? { ok: true, text: `Marked as ${LABEL_NAME[label].toLowerCase()}. Pages like it will be read the same way.` }
          : { ok: false, text: 'This page has no headings or field labels to learn from. Tick Read scans to read it first.' }
      );
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'Could not save the label' });
    } finally {
      setSaving(false);
    }
  };
  const pageKey = page ? `${page.file}:${page.page}` : '';

  // Each step opens on the page that holds what was read. Saving within a step leaves the page alone.
  const firstSpotPage = spots[0]?.page;
  useEffect(() => {
    if (firstSpotPage != null) setIndex(firstSpotPage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field]);

  useEffect(() => {
    if (!page) return;
    const hit = drawn.current.get(pageKey);
    setImage(hit ?? null);
    if (hit) return;
    let cancelled = false;
    (async () => {
      const rendered = await rasterizePdf(await loader.current(page.file), page.page);
      const one = rendered[page.page - 1];
      if (cancelled || !one) return;
      const url = URL.createObjectURL(new Blob([one.jpeg], { type: 'image/jpeg' }));
      const made = { key: pageKey, url, ratio: one.height / one.width };
      drawn.current.set(pageKey, made);
      setImage(made);
    })().catch((err) => {
      if (!cancelled) setMessage({ ok: false, text: err instanceof Error ? err.message : 'Could not draw the page' });
    });
    return () => {
      cancelled = true;
    };
    // The page is identified by its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageKey]);

  useEffect(() => {
    const cache = drawn.current;
    return () => cache.forEach((i) => URL.revokeObjectURL(i.url));
  }, []);

  // The window may be a separate browser window, whose own ResizeObserver must watch the element.
  useEffect(() => {
    if (!holder) return;
    const view = holder.ownerDocument.defaultView as (Window & typeof globalThis) | null;
    const Observer = view?.ResizeObserver ?? window.ResizeObserver;
    const measure = () => setRoom({ w: holder.clientWidth, h: holder.clientHeight });
    measure();
    const watch = new Observer(measure);
    watch.observe(holder);
    return () => watch.disconnect();
  }, [holder]);

  const chooseFit = (next: Fit) => {
    setFit(next);
    try {
      window.localStorage.setItem(FIT_KEY, next);
    } catch {
      // Without storage the choice lasts until the window is closed.
    }
  };

  // Bring the marked text into view (only when the page is wider than the window and scrolls).
  const marked = spots.find((s) => s.page === index)?.segment;
  useEffect(() => {
    const box = scroller.current;
    if (!box || fit !== 'width' || image?.key !== pageKey) return;
    // The window the page is drawn in: the main one may be covered, and then it pauses these frames.
    const view = box.ownerDocument.defaultView ?? window;
    const frame = view.requestAnimationFrame(() => {
      const picture = box.querySelector('img');
      if (picture) box.scrollTop = marked ? Math.max(0, marked.y * picture.clientHeight - box.clientHeight / 3) : 0;
    });
    return () => view.cancelAnimationFrame(frame);
  }, [image, pageKey, marked, field, fit]);

  // A different invoice length shows different pages, so anything picked on the old ones is let go. Opening
  // the window is not a change: it stays on the page of the value read.
  const lengthShown = useRef(invoicePages);
  useEffect(() => {
    if (lengthShown.current === invoicePages) return;
    lengthShown.current = invoicePages;
    setIndex(0);
    setPicks([]);
    setDoubt(null);
  }, [invoicePages]);

  /** Where the page shown sits in the whole packet, counting the invoice. */
  const packetPage = page ? inReadingOrder(pages).findIndex((p) => p.page.file === page.file && p.page.page === page.page) + 1 : 0;

  const goTo = (next: number) => {
    setStep(next);
    setPicks([]);
    setDoubt(null);
    setMessage(null);
    stopSelecting();
  };

  /** Leave area selection, letting go of every box drawn. */
  function stopSelecting() {
    setSelecting(false);
    setAreaBox(null);
    setAreas([]);
  }

  /** One clicked place moves on to the next field; several picked ones stay on this one. */
  const save = async (places: Rule[], several = false) => {
    const previous = saved[field];
    const rule = combineRule(places, previous);
    if (!rule) return;
    setSaving(true);
    setDoubt(null);
    try {
      await saveRule(broker, field, rule);
      await onChanged();
      setLast({ field, previous });
      const value = applyRule(field, rule, candidates);
      const count = placesOf(rule).length;
      // Picks are kept until here, so a refused or failed save loses none of them.
      setPicks([]);
      stopSelecting();
      if (!several) setStep(step + 1);
      setMessage({
        ok: true,
        text: `Saved ${FIELD_NAMES[field]}${value ? `: ${shown(field, value)}` : ''}${count > 1 ? ` (${count} places remembered)` : ''}.`,
      });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'Could not save' });
    } finally {
      setSaving(false);
    }
  };

  const click = (clicked: Segment, multi: boolean) => {
    if (saving || done) return;
    // For a stop, its name or street may be clicked: the city line under it is what gets taught.
    const segment =
      isStop && !isCityLine(clicked.text) ? (cityLineBelow(candidates[index].segments, clicked) ?? clicked) : clicked;
    setMessage(null);
    setDoubt(null);
    if (readValue(field, segment.text) == null) {
      setMessage({ ok: false, text: `That text holds no ${FIELD_NAMES[field]}. Click another.` });
      return;
    }
    // A Ctrl+click starts picking several; from then on every click adds one, with or without Ctrl, until
    // Save is pressed. Clicking a pick again leaves it picked.
    if (multi || picks.length > 0) {
      setPicks((current) =>
        current.some((p) => p.segment === segment) ? current : [...current, { segment, page: index }]
      );
      return;
    }
    teach([{ segment, page: index }], false);
  };

  /** Turn picked texts into places and save them, provided each reads back what was picked. */
  const teach = (picked: { segment: Segment; page: number }[], several: boolean) => {
    // Of several amounts the total, the largest, is looked for first.
    const figure = (s: Segment) => Number(readValue('amount', s.text)?.value ?? 0);
    const chosen = field === 'amount' ? [...picked].sort((a, b) => figure(b.segment) - figure(a.segment)) : picked;
    const places: Rule[] = [];
    let wrong: { reads: string | null } | null = null;
    for (const pick of chosen) {
      const rule = teachRule(field, candidates[pick.page], pick.segment);
      const clicked = readValue(field, pick.segment.text)?.value;
      if (!rule || clicked == null) continue;
      places.push(rule);
      const reads = applyRule(field, rule, candidates);
      // Any figure of a "Total" column stands for the column's total.
      const right = rule.column
        ? reads != null
        : field === 'domain'
          ? reads?.split(',').includes(clicked)
          : field === 'pickup' || field === 'delivery'
            ? reads?.split(' | ').includes(clicked)
            : reads === clicked;
      if (!right) wrong ??= { reads };
    }
    if (places.length === 0) return;
    // Saved straight away only when every place gives back exactly what was picked.
    if (wrong) setDoubt({ places, reads: wrong.reads, several });
    else void save(places, several);
  };

  const unpick = (segment: Segment) => {
    setDoubt(null);
    setPicks((current) => current.filter((p) => p.segment !== segment));
  };

  const undo = async () => {
    if (!last) return;
    setSaving(true);
    try {
      if (last.previous) await saveRule(broker, last.field, last.previous);
      else await forgetRule(broker, last.field);
      await onChanged();
      goTo(FIELDS.indexOf(last.field));
      setLast(null);
      setMessage({ ok: true, text: `Undone. Pick the ${FIELD_NAMES[last.field]} again.` });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'Could not undo' });
    } finally {
      setSaving(false);
    }
  };

  const forget = async () => {
    setSaving(true);
    try {
      await forgetRule(broker, field);
      await onChanged();
      setLast(null);
      setMessage({ ok: true, text: `The ${FIELD_NAMES[field]} rule was removed.` });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : 'Could not remove the rule' });
    } finally {
      setSaving(false);
    }
  };

  // ---- places saved for this field, and what to do about a listed stop ----

  /** What each saved place of this field reads on these pages. */
  const chips = useMemo(
    () =>
      done
        ? []
        : placesOf(saved[field]).map((place, at) => ({
            at,
            exclude: !!place.exclude,
            reads: place.exclude ? excludedValues(field, place, candidates) : (applyRule(field, place, candidates)?.split(field === 'domain' ? ',' : ' | ') ?? []),
          })),
    // `saved` is rebuilt on every render; the rules it comes from are what change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [done, field, rules, candidates]
  );

  const failed = (err: unknown, fallback: string) => setMessage({ ok: false, text: err instanceof Error ? err.message : fallback });

  /** Saves a field's rule from the places left, or forgets it when none is. */
  const store = async (which: RuleField, places: Rule[]) => {
    const rule = combineRule(places, undefined);
    if (rule) await saveRule(broker, which, rule);
    else await forgetRule(broker, which);
  };

  const removePlace = async (at: number) => {
    setSaving(true);
    try {
      await store(field, placesOf(saved[field]).filter((_, i) => i !== at));
      await onChanged();
      setLast(null);
      setMessage({ ok: true, text: 'That place was removed.' });
    } catch (err) {
      failed(err, 'Could not remove the place');
    } finally {
      setSaving(false);
    }
  };

  /** The place that reads this stop and no other, anchored on its heading when that is its alone. */
  const stopPlace = (stop: Stop, which: RuleField): Rule | null => {
    const found = stopCityLine(stop, candidates);
    const rule = found && teachRule(which, candidates[found.page], found.segment);
    if (!found || !rule) return null;
    // A heading shared with other stops would take them along, so such a stop is told apart by its spot.
    const reads = applyRule(which, rule, candidates)?.split(' | ') ?? [];
    if (rule.label && reads.length > 1) {
      return { label: null, inline: false, dx: 0, dy: 0, x: found.segment.x, y: found.segment.y, page: candidates[found.page].position };
    }
    return rule;
  };

  /** "Not a stop", or "It's a delivery": remembered for this broker by where the stop is written. */
  const reviseStop = async (stop: Stop, move: boolean) => {
    if (!isStop) return;
    const other: RuleField = field === 'pickup' ? 'delivery' : 'pickup';
    const place = stopPlace(stop, field);
    if (!place) {
      setMessage({ ok: false, text: 'That stop could not be found on the pages.' });
      return;
    }
    setSaving(true);
    try {
      await store(field, [{ ...place, exclude: true }, ...placesOf(saved[field])]);
      if (move) {
        const places = [place];
        // A taught kind replaces what was read, so what is already read of the other kind is taught with it.
        if (!saved[other]) {
          for (const s of reading?.rateCon.stops.filter((x) => x.type === other) ?? []) {
            const existing = stopPlace(s, other);
            if (existing) places.push(existing);
          }
        }
        await store(other, [...places, ...placesOf(saved[other])]);
      }
      await onChanged();
      setLast(null);
      setMessage({ ok: true, text: move ? `${stop.place} is now a ${other}.` : `${stop.place} is no longer read as a stop.` });
    } catch (err) {
      failed(err, 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  // ---- selecting an area ----

  const everyArea: MarkedArea[] = areaBox ? [...areas, { page: index, box: areaBox }] : areas;
  /** The stops in each area, read from the text lying in it. */
  const areaStops = everyArea.map((a) => stopsInArea(candidates[a.page]?.segments ?? [], a.box, field === 'delivery' ? 'delivery' : 'pickup'));
  const areaBoxStops = areaBox ? areaStops[areaStops.length - 1] : [];
  const areaRows = areaBox && page ? rowsOf(segmentsInArea(page.segments, areaBox)) : [];
  const areaTotal = areaStops.reduce((n, s) => n + s.length, 0);

  const keepArea = () => {
    if (!areaBox || areaBoxStops.length === 0) return;
    setAreas((current) => [...current, { page: index, box: areaBox }]);
    setAreaBox(null);
  };

  const saveAreas = () => {
    const picked = areaStops.flatMap((found, i) => found.map((f) => ({ segment: f.city, page: everyArea[i].page })));
    if (picked.length > 0) teach(picked, true);
  };

  // Escape lets go of the boxes, in the window the page is drawn in.
  useEffect(() => {
    if (!selecting || !holder) return;
    const doc = holder.ownerDocument;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stopSelecting();
    };
    doc.addEventListener('keydown', onKey);
    return () => doc.removeEventListener('keydown', onKey);
    // stopSelecting only sets state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selecting, holder]);

  // A box belongs to the page it was drawn on.
  useEffect(() => setAreaBox(null), [index]);

  const value = done ? '' : currentValue(field, reading, broker) || (field === 'amount' && mentioned ? shown('amount', mentioned) : mentioned);
  const logoMarking = useLogoMarking({
    active: !done && field === 'broker',
    broker,
    page,
    loadFile: (name) => loader.current(name),
    onChanged: onLogosChanged,
  });

  const next = () => {
    // A domain is only checked on later rate cons once saved, so confirming it saves it.
    const spot = spots[0];
    if (field === 'domain' && spot && !saved.domain) {
      const rule = teachRule('domain', candidates[spot.page], spot.segment);
      const guess = value.split(', ')[0];
      if (rule && guess) {
        void save([{ ...rule, value: guess }]);
        return;
      }
    }
    // Confirming a value read from the text teaches the place it was read from, so it is read there next time.
    // Stops are left to be taught by a click or an area, since one place would replace all of them.
    if (!isStop && field !== 'domain' && value && spot && !saved[field] && readValue(field, spot.segment.text) != null) {
      teach([{ segment: spot.segment, page: spot.page }], false);
      return;
    }
    goTo(step + 1);
  };
  const button = 'border border-border bg-panel px-3 py-1.5 text-xs text-accent hover:border-accent disabled:opacity-50';
  const small = 'border border-border bg-panel px-2 py-0.5 text-xs text-accent hover:border-accent disabled:opacity-50';
  const quiet = 'text-xs text-muted underline hover:text-red';
  const several = picks.length > 0;

  const title = `Teach ${broker} (invoice #${invoiceNo})`;

  const content = (
    <>
      {/* One tab per field, in the order they are taken; a tick marks the ones with a saved rule. */}
      <ol className="flex shrink-0 flex-wrap border-b border-border px-2" aria-label="Fields">
        {FIELDS.map((f, i) => (
          <li key={f} className="flex-1">
            <button
              type="button"
              aria-current={i === step ? 'step' : undefined}
              onClick={() => goTo(i)}
              className={`w-full whitespace-nowrap border-b-2 px-3 py-2 text-xs capitalize ${
                i === step ? 'border-accent font-semibold text-ink' : 'border-transparent text-muted hover:text-ink'
              }`}
            >
              {FIELD_NAMES[f]}
              {saved[f] && <span className="text-green"> ✓</span>}
            </button>
          </li>
        ))}
      </ol>

      {/*
        The page has its own column and the panel its own, which scrolls by itself: whatever appears in the
        panel (stops, picks, areas, notices) never moves or resizes the page. In a narrow window the panel is
        a fixed-height band above the page instead.
      */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <aside className="order-first h-[40%] shrink-0 overflow-y-auto border-b border-border bg-surface md:order-last md:h-auto md:w-[340px] md:border-b-0 md:border-l">
      <div className="px-3 py-2">
        {done ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 text-sm text-green">✓ All fields are done.</p>
            <button type="button" onClick={onClose} className="btn-primary px-5 py-2 text-sm">
              Finish
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-[10px] uppercase tracking-widest text-label">
                {FIELD_NAMES[field]}
                {reading?.taught.includes(field) && (
                  <span className="ml-1.5 border border-border px-1 text-[9px] normal-case tracking-normal text-accent">
                    taught
                  </span>
                )}
              </div>
              {stops.length > 0 ? (
                <div className="my-0.5">
                  <div className="mb-0.5 text-sm font-semibold text-ink">
                    {stops.length} {stops.length === 1 ? field : field === 'pickup' ? 'pickups' : 'deliveries'} read
                  </div>
                  <StopList
                    stops={stops}
                    actions={(stop) => {
                      const link = 'text-[11px] text-muted underline hover:text-ink disabled:opacity-50';
                      return (
                        <>
                          <button type="button" disabled={saving} onClick={() => void reviseStop(stop, true)} className={link}>
                            {field === 'pickup' ? 'It’s a delivery' : 'It’s a pickup'}
                          </button>
                          <button type="button" disabled={saving} onClick={() => void reviseStop(stop, false)} className={link}>
                            Not a stop
                          </button>
                        </>
                      );
                    }}
                  />
                </div>
              ) : (
                <div className={`break-words text-base font-semibold ${value ? 'text-ink' : 'text-muted'}`}>
                  {value || 'Not found'}
                </div>
              )}
              <div className="text-xs text-muted">
                {several
                  ? 'Click more, on any page, then save.'
                  : page && page.segments.length === 0
                    ? 'This page is a picture, with no text to click. A logo can be marked on it under Broker.'
                  : mentioned
                    ? 'Found in the rate con text. Click where it is written to teach the exact place.'
                    : isStop
                    ? 'Click a stop’s name, street or city. Several stops: Ctrl+click each, then save.'
                    : `${value ? 'Wrong? Click the right text.' : 'Click it on the page.'} Ctrl+click to pick several.`}
                {saved[field] && placesOf(saved[field]).length > 1 && ` ${placesOf(saved[field]).length} places remembered.`}
              </div>
            </div>
            {/* The buttons come first in the panel, whatever the text below them holds. */}
            <div className="order-first flex w-full flex-wrap items-center gap-2">
            {isStop && !several && (
              <button
                type="button"
                disabled={saving}
                aria-pressed={selecting}
                onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
                className={selecting ? 'border border-accent bg-panel px-2 py-1 text-xs text-accent' : button}
              >
                {selecting ? 'Done selecting' : 'Select area'}
              </button>
            )}
            {saved[field] && !several && (
              <button type="button" disabled={saving} onClick={() => void forget()} className={quiet}>
                Forget rule
              </button>
            )}
            {several ? (
              <>
                <button type="button" disabled={saving} onClick={() => setPicks([])} className={quiet}>
                  Clear picks
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => teach(picks, true)}
                  className="btn-primary px-5 py-2 text-sm"
                >
                  Save {picks.length} picked
                </button>
              </>
            ) : (
              <button type="button" disabled={saving} onClick={next} className="btn-primary px-5 py-2 text-sm">
                {value ? '✓ Correct, next' : 'Skip'}
              </button>
            )}
            </div>
          </div>
        )}
        {!done && field === 'broker' && <LogoPanel marking={logoMarking} logos={logos} seen={reading?.logo} />}
        {chips.length > 0 && (
          <ul className="mt-1 flex flex-wrap gap-1" aria-label="Saved places">
            {chips.map((chip) => (
              <li key={chip.at} className="flex items-center border border-border bg-panel text-[11px]">
                <span
                  className={`max-w-[200px] truncate px-1.5 py-0.5 ${chip.exclude ? 'text-red line-through' : 'text-ink'}`}
                  title={chip.reads.length ? chip.reads.join(' | ') : 'Reads nothing on this invoice'}
                >
                  {chip.reads.length ? chip.reads.map((r) => shown(field, r)).join(' · ') : chip.exclude ? 'nothing here' : 'reads nothing here'}
                </span>
                <button
                  type="button"
                  aria-label={`Remove place ${chip.at + 1}`}
                  disabled={saving}
                  onClick={() => void removePlace(chip.at)}
                  className="px-1 py-0.5 text-muted hover:text-red"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
        {isStop && selecting && (
          <div className="mt-1 space-y-1 border border-border bg-panel p-1.5 text-xs" aria-label="Selected areas">
            {areas.length > 0 && (
              <ul className="flex flex-wrap gap-1">
                {areas.map((a, i) => (
                  <li key={i} className="flex items-center border border-[#2563eb] text-[11px]">
                    <button type="button" onClick={() => setIndex(a.page)} className="px-1.5 py-0.5 text-ink" title="Show its page">
                      {areaStops[i].length} {areaStops[i].length === 1 ? 'stop' : 'stops'}
                      {candidates.length > 1 && <span className="text-muted"> · page {a.page + 1}</span>}
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove area ${i + 1}`}
                      onClick={() => setAreas((current) => current.filter((_, j) => j !== i))}
                      className="px-1 py-0.5 text-muted hover:text-red"
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {!areaBox ? (
              <div className="text-muted">
                Drag a box around the {field === 'pickup' ? 'pickups' : 'deliveries'} on the page. Esc cancels.
              </div>
            ) : areaBoxStops.length === 0 ? (
              <div className="text-yellow">
                No city, state and zip found in that area. Drag again to adjust it.
                {areaRows.length > 0 && <span className="block truncate text-muted">{areaRows.join(' / ')}</span>}
              </div>
            ) : (
              <div>
                <div className="mb-0.5 text-muted">
                  Found {areaBoxStops.length} {areaBoxStops.length === 1 ? field : field === 'pickup' ? 'pickups' : 'deliveries'}:
                </div>
                <StopList stops={areaBoxStops.map((f) => f.stop)} />
                <div className="mt-0.5 truncate text-[11px] text-muted" title={areaRows.join(' / ')}>
                  {areaRows.join(' / ')}
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={saving || areaTotal === 0} onClick={saveAreas} className="btn-primary px-3 py-1 text-xs">
                Save {areaTotal > 0 ? areaTotal : ''} {areaTotal === 1 ? 'stop' : 'stops'}
              </button>
              {areaBoxStops.length > 0 && (
                <button type="button" onClick={keepArea} className={button}>
                  Add another area
                </button>
              )}
              <button type="button" onClick={stopSelecting} className={quiet}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {several && (
          <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Picked">
            {picks.map((p) => (
              <li
                key={`${p.page}:${candidates[p.page].segments.indexOf(p.segment)}`}
                className="flex items-center border border-[#2563eb] bg-panel text-xs"
              >
                <button
                  type="button"
                  onClick={() => setIndex(p.page)}
                  title="Show its page"
                  className="max-w-[220px] truncate px-2 py-0.5 text-ink"
                >
                  {p.segment.text}
                  {candidates.length > 1 && <span className="text-muted"> · page {p.page + 1}</span>}
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${p.segment.text}`}
                  disabled={saving}
                  onClick={() => unpick(p.segment)}
                  className="px-1.5 py-0.5 text-muted hover:text-red"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
        {doubt && (
          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-yellow">
            <span>
              Not saved: this rule would read {doubt.reads ? `“${shown(field, doubt.reads)}”` : 'nothing'} instead.{' '}
              {doubt.several ? 'Remove the wrong pick' : 'Click other text'}, or save it anyway.
            </span>
            <button
              type="button"
              disabled={saving || !doubt.reads}
              onClick={() => void save(doubt.places, doubt.several)}
              className={button}
            >
              Save anyway
            </button>
          </div>
        )}
        {(message || saving || last) && (
          <div className="mt-1 flex flex-wrap items-center gap-3 text-xs">
            <span className={message && !message.ok ? 'text-red' : 'text-green'}>{saving ? 'Saving…' : message?.text}</span>
            {last && !saving && (
              <button type="button" onClick={() => void undo()} className="text-muted underline hover:text-red">
                Undo last save
              </button>
            )}
          </div>
        )}
      </div>

      {/* Which pages are the carrier's invoice is a setting of the carrier, not of this broker. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-3 py-1.5 text-xs text-muted">
        <label className="flex items-center gap-1.5">
          {carrier} invoice is
          <select
            aria-label="Invoice pages"
            value={invoicePages}
            disabled={saving}
            onChange={(e) => void onInvoicePages(Number(e.target.value))}
            className="border border-border bg-panel px-1.5 py-0.5 text-xs text-ink"
          >
            {Array.from({ length: MOST_INVOICE_PAGES }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? 'page' : 'pages'}
              </option>
            ))}
          </select>
        </label>
        {/* Not offered on the last page, where it would leave nothing to read. */}
        {packetPage > 0 && packetPage <= MOST_INVOICE_PAGES && packetPage < pages.length && (
          <button type="button" disabled={saving} onClick={() => void onInvoicePages(packetPage)} className={small}>
            This page is still the invoice
          </button>
        )}
      </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* A row of one height, always: the page below never moves when it changes. */}
      <div className="flex h-8 shrink-0 items-center gap-x-3 overflow-hidden whitespace-nowrap border-b border-border px-3 text-xs text-muted">
        {candidates.length > 1 && (
          <span className="flex items-center gap-1.5">
            <button type="button" aria-label="Previous page" disabled={index === 0} onClick={() => setIndex(index - 1)} className={small}>
              ‹
            </button>
            <span className="tabular-nums">
              Page {index + 1} of {candidates.length}
            </span>
            <button
              type="button"
              aria-label="Next page"
              disabled={index >= candidates.length - 1}
              onClick={() => setIndex(index + 1)}
              className={small}
            >
              ›
            </button>
          </span>
        )}
        {shownLabel && <PageLabelPicker label={shownLabel} disabled={saving} onPick={(l) => void relabel(l)} />}
        <span className="ml-auto flex items-center gap-2">
          <span role="group" aria-label="Page size" className="flex">
            {(
              [
                ['page', 'Fit page'],
                ['width', 'Fit width'],
              ] as const
            ).map(([mode, text]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={fit === mode}
                onClick={() => chooseFit(mode)}
                className={`border px-2 py-0.5 ${fit === mode ? 'border-accent text-accent' : 'border-border text-muted hover:text-ink'}`}
              >
                {text}
              </button>
            ))}
          </span>
          {packetPage > 0 && <span className="tabular-nums">Packet page {packetPage}</span>}
        </span>
      </div>

      {/* The page fills what is left: whole in Fit page, or as wide as the window and scrolled in Fit width. */}
      <div ref={holderRef} className={`min-h-0 flex-1 bg-surface ${fit === 'page' ? 'overflow-hidden' : 'overflow-y-auto'}`}>
        {!page ? (
          <p className="p-4 text-sm text-red">
            No page is left after the invoice. If the invoice is shorter, change its page count above.
          </p>
        ) : image?.key !== pageKey ? (
          <p className="py-10 text-center text-sm text-muted">Loading the page…</p>
        ) : (
          <div
            className={`relative select-none bg-white ${fit === 'page' ? 'mx-auto' : 'w-full'}`}
            style={fit === 'page' && room.w > 0 && room.h > 0 ? { width: Math.max(1, Math.floor(Math.min(room.w, room.h / image.ratio))) } : undefined}
          >
            <img src={image.url} alt={`Page ${index + 1} of the rate confirmation`} draggable={false} className="block w-full" />
            {page.segments.map((s, i) => {
              const isMarked =
                remembered.has(s) || stopMarks.has(s) || spots.some((spot) => spot.page === index && spot.segment === s);
              return (
                <button
                  key={i}
                  type="button"
                  title={s.text}
                  aria-label={s.text}
                  aria-pressed={isMarked}
                  disabled={saving || done}
                  hidden={logoMarking.on || selecting}
                  onClick={(e) => click(s, e.ctrlKey || e.metaKey)}
                  className={`absolute rounded-sm border ${
                    picks.some((p) => p.segment === s)
                      ? 'border-2 border-[#2563eb] bg-[#3b82f6]/40'
                      : isMarked
                        ? 'border-2 border-[#16a34a] bg-[#22c55e]/30'
                        : 'border-transparent hover:border-blue-600 hover:bg-blue-500/20'
                  }`}
                  style={{ left: `${s.x * 100}%`, top: `${s.y * 100}%`, width: `${s.w * 100}%`, height: `${s.h * 115}%` }}
                />
              );
            })}
            <LogoMarker marking={logoMarking} />
            <BoxMarker
              on={selecting && isStop}
              box={areaBox}
              onBox={setAreaBox}
              picture={areaPicture}
              others={areas.filter((a) => a.page === index).map((a) => a.box)}
            />
          </div>
        )}
      </div>
      </div>
      </div>
    </>
  );

  if (popup) {
    return (
      <PopupWindow target={popup} title={title} onClose={onClose}>
        <h1 className="shrink-0 truncate border-b border-border bg-surface px-4 py-2 text-sm font-semibold text-ink">{title}</h1>
        {content}
      </PopupWindow>
    );
  }
  // A browser that blocks the separate window gets one inside the page instead.
  return (
    <FloatingWindow title={title} storageKey="opsdesk.teachWindow" onClose={onClose}>
      <p className="shrink-0 border-b border-border px-4 py-1.5 text-xs text-yellow">
        Your browser blocked the separate window. Allow pop-ups for this site, then press Teach again.
      </p>
      {content}
    </FloatingWindow>
  );
}
