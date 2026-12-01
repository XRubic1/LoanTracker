import { useEffect, useMemo, useRef, useState } from 'react';
import { FloatingWindow } from '@/components/FloatingWindow';
import { PopupWindow } from '@/components/PopupWindow';
import { LogoMarker, LogoPanel, useLogoMarking } from '@/components/TeachLogo';
import { StopList } from '@/components/StopList';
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
import { inReadingOrder } from '@/lib/rateCon';
import { forgetRule, saveRule } from '@/lib/rateConRulesDb';
import { rasterizePdf } from '@/lib/rasterizePdf';
import { cityLineBelow, isCityLine, stopSegments } from '@/lib/stopDetails';

/** The order the steps are taken in. */
const FIELDS: RuleField[] = ['load', 'amount', 'broker', 'carrier', 'pickup', 'delivery', 'domain'];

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
  const scroller = useRef<HTMLDivElement>(null);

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

  // Bring the marked text into view.
  const marked = spots.find((s) => s.page === index)?.segment;
  useEffect(() => {
    const box = scroller.current;
    if (!box || image?.key !== pageKey) return;
    // The window the page is drawn in: the main one may be covered, and then it pauses these frames.
    const view = box.ownerDocument.defaultView ?? window;
    const frame = view.requestAnimationFrame(() => {
      const picture = box.querySelector('img');
      if (picture) box.scrollTop = marked ? Math.max(0, marked.y * picture.clientHeight - box.clientHeight / 3) : 0;
    });
    return () => view.cancelAnimationFrame(frame);
  }, [image, pageKey, marked, field]);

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
  };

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
    goTo(step + 1);
  };
  const button = 'border border-border bg-panel px-3 py-1.5 text-xs text-accent hover:border-accent disabled:opacity-50';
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

      {/* Never more than half the window, so the page below stays in view however many are picked. */}
      <div className="max-h-[50%] shrink-0 overflow-y-auto border-b border-border bg-surface px-4 py-3">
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
                <div className="my-1">
                  <div className="mb-1 text-sm font-semibold text-ink">
                    {stops.length} {stops.length === 1 ? field : field === 'pickup' ? 'pickups' : 'deliveries'} read
                  </div>
                  <StopList stops={stops} />
                </div>
              ) : (
                <div className={`break-words text-lg font-semibold ${value ? 'text-ink' : 'text-muted'}`}>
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
        )}
        {!done && field === 'broker' && <LogoPanel marking={logoMarking} logos={logos} seen={reading?.logo} />}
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
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-1.5 text-xs text-muted">
        <label className="flex items-center gap-2">
          {carrier} invoice is
          <select
            aria-label="Invoice pages"
            value={invoicePages}
            disabled={saving}
            onChange={(e) => void onInvoicePages(Number(e.target.value))}
            className="border border-border bg-panel px-2 py-1 text-xs text-ink"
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
          <button type="button" disabled={saving} onClick={() => void onInvoicePages(packetPage)} className={button}>
            This page is still the invoice
          </button>
        )}
        {packetPage > 0 && <span className="ml-auto tabular-nums">Packet page {packetPage}</span>}
      </div>

      {candidates.length > 1 && (
        <div className="flex shrink-0 items-center justify-center gap-3 border-b border-border px-4 py-1.5 text-xs text-muted">
          <button type="button" disabled={index === 0} onClick={() => setIndex(index - 1)} className={button}>
            ‹ Previous
          </button>
          <span className="tabular-nums">
            Page {index + 1} of {candidates.length}
          </span>
          <button
            type="button"
            disabled={index >= candidates.length - 1}
            onClick={() => setIndex(index + 1)}
            className={button}
          >
            Next ›
          </button>
        </div>
      )}

      {/* The page fills what is left and scrolls on its own; a wider window shows it larger. */}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto bg-surface">
        {!page ? (
          <p className="p-4 text-sm text-red">
            No page is left after the invoice. If the invoice is shorter, change its page count above.
          </p>
        ) : image?.key !== pageKey ? (
          <p className="py-10 text-center text-sm text-muted">Loading the page…</p>
        ) : (
          <div className="relative w-full select-none bg-white">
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
                  hidden={logoMarking.on}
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
          </div>
        )}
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
