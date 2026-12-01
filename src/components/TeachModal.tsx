import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '@/components/Modal';
import { brokerDomainGuess, findSpots, teachPages, type ReadPage, type Reading, type RuleBook } from '@/lib/batchReading';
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
import { forgetRule, saveRule } from '@/lib/rateConRulesDb';
import { rasterizePdf } from '@/lib/rasterizePdf';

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
  invoiceNo,
  pages,
  reading,
  rules,
  loadFile,
  onChanged,
  onClose,
}: {
  broker: string;
  invoiceNo: string;
  pages: ReadPage[];
  /** What this invoice reads as now; undefined when nothing was found. */
  reading: Reading | undefined;
  rules: RuleBook;
  /** The bytes of one of the invoice's files, to draw its pages. */
  loadFile: (name: string) => Promise<Uint8Array>;
  /** Called after a rule was saved or removed. */
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const candidates = useMemo(() => teachPages(pages), [pages]);
  const [step, setStep] = useState(0);
  const [index, setIndex] = useState(0);
  const [image, setImage] = useState<{ key: string; url: string; ratio: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  /** The last save, so a wrong click can be taken back. */
  const [last, setLast] = useState<{ field: RuleField; previous: Rule | undefined } | null>(null);
  /** Places that would read something other than what was clicked, waiting for a decision. */
  const [doubt, setDoubt] = useState<{ places: Rule[]; reads: string | null } | null>(null);
  /** Texts picked while Ctrl is held; saved together when it is released. */
  const [picks, setPicks] = useState<{ segment: Segment; page: number }[]>([]);
  const drawn = useRef(new Map<string, { key: string; url: string; ratio: number }>());
  const loader = useRef(loadFile);
  loader.current = loadFile;
  const scroller = useRef<HTMLDivElement>(null);

  const done = step >= FIELDS.length;
  const field = FIELDS[Math.min(step, FIELDS.length - 1)];
  const saved = rules[brokerKey(broker)] ?? {};
  const spots = useMemo(
    () => (done ? [] : findSpots(field, reading, candidates, broker)),
    [done, field, reading, candidates, broker]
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
  const page = candidates[index];
  const pageKey = page ? `${page.file}:${page.page}` : '';

  // Each step opens on the page that holds what was read.
  const firstSpotPage = spots[0]?.page;
  useEffect(() => {
    if (firstSpotPage != null) setIndex(firstSpotPage);
  }, [field, firstSpotPage]);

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
    const frame = window.requestAnimationFrame(() => {
      const picture = box.querySelector('img');
      if (picture) box.scrollTop = marked ? Math.max(0, marked.y * picture.clientHeight - box.clientHeight / 3) : 0;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [image, pageKey, marked, field]);

  const goTo = (next: number) => {
    setStep(next);
    setPicks([]);
    setDoubt(null);
    setMessage(null);
  };

  const save = async (places: Rule[]) => {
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
      setStep(step + 1);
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

  const click = (segment: Segment, multi: boolean) => {
    if (saving || done) return;
    setMessage(null);
    setDoubt(null);
    if (readValue(field, segment.text) == null) {
      setMessage({ ok: false, text: `That text holds no ${FIELD_NAMES[field]}. Click another.` });
      return;
    }
    // With Ctrl held, picks collect until it is released. Clicking a pick again leaves it picked.
    if (multi) {
      setPicks((current) =>
        current.some((p) => p.segment === segment) ? current : [...current, { segment, page: index }]
      );
      return;
    }
    // A plain click also keeps anything already picked.
    const chosen = [...picks.filter((p) => p.segment !== segment), { segment, page: index }];
    setPicks([]);
    teach(chosen);
  };

  /** Turn picked texts into places and save them, provided each reads back what was picked. */
  const teach = (picked: { segment: Segment; page: number }[]) => {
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
    if (wrong) setDoubt({ places, reads: wrong.reads });
    else void save(places);
  };

  const teachPicks = () => {
    if (saving || picks.length === 0) return;
    const chosen = picks;
    setPicks([]);
    teach(chosen);
  };
  const release = useRef(teachPicks);
  release.current = teachPicks;
  useEffect(() => {
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Control' || e.key === 'Meta') release.current();
    };
    window.addEventListener('keyup', up);
    return () => window.removeEventListener('keyup', up);
  }, []);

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

  const value = done ? '' : currentValue(field, reading, broker);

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
  const turn = (to: number) => {
    setIndex(to);
    setDoubt(null);
  };

  return (
    <Modal
      open
      // A click beside the popup does nothing, so work is not lost by accident.
      onClose={() => {}}
      title={`Teach ${broker} (invoice #${invoiceNo})`}
      panelClassName="panel-surface rounded-xl p-5 w-[900px] max-w-[96vw] max-h-[95vh] overflow-y-auto"
    >
      <div className="space-y-3">
        {/* One tab per field, in the order they are taken; a tick marks the ones with a saved rule. */}
        <ol className="flex flex-wrap border-b border-border" aria-label="Fields">
          {FIELDS.map((f, i) => (
            <li key={f} className="flex-1">
              <button
                type="button"
                aria-current={i === step ? 'step' : undefined}
                onClick={() => goTo(i)}
                className={`-mb-px w-full whitespace-nowrap border-b-2 px-3 py-2 text-xs capitalize ${
                  i === step ? 'border-accent font-semibold text-ink' : 'border-transparent text-muted hover:text-ink'
                }`}
              >
                {FIELD_NAMES[f]}
                {saved[f] && <span className="text-green"> ✓</span>}
              </button>
            </li>
          ))}
        </ol>

        <div className="border border-border bg-surface px-4 py-3">
          {done ? (
            <p className="text-sm text-green">✓ All fields are done.</p>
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
                <div className={`break-words text-lg font-semibold ${value ? 'text-ink' : 'text-muted'}`}>
                  {value || 'Not found'}
                </div>
                <div className="text-xs text-muted">
                  {value ? 'Wrong? Click the right text.' : 'Click it on the page.'} Hold Ctrl to pick several.
                  {saved[field] && placesOf(saved[field]).length > 1 && ` ${placesOf(saved[field]).length} places remembered.`}
                </div>
              </div>
              {picks.length > 0 && (
                <>
                  <button type="button" disabled={saving} onClick={teachPicks} className={button}>
                    Save {picks.length} picked
                  </button>
                  <button type="button" disabled={saving} onClick={() => setPicks([])} className={quiet}>
                    Clear picks
                  </button>
                </>
              )}
              {saved[field] && (
                <button type="button" disabled={saving} onClick={() => void forget()} className={quiet}>
                  Forget rule
                </button>
              )}
              <button type="button" disabled={saving} onClick={next} className="btn-primary px-5 py-2 text-sm">
                {value ? '✓ Correct, next' : 'Skip'}
              </button>
            </div>
          )}
          {doubt && (
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-yellow">
              <span>
                Not saved: this rule would read {doubt.reads ? `“${shown(field, doubt.reads)}”` : 'nothing'} instead. Click
                other text, or save it anyway.
              </span>
              <button type="button" disabled={saving || !doubt.reads} onClick={() => void save(doubt.places)} className={button}>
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

        {candidates.length > 1 && (
          <div className="flex items-center gap-3 text-xs text-muted">
            <button type="button" disabled={index === 0} onClick={() => turn(index - 1)} className="text-accent disabled:opacity-40">
              ‹ Previous
            </button>
            Page {index + 1} of {candidates.length}
            <button
              type="button"
              disabled={index >= candidates.length - 1}
              onClick={() => turn(index + 1)}
              className="text-accent disabled:opacity-40"
            >
              Next ›
            </button>
          </div>
        )}

        {!page ? (
          <p className="text-sm text-red">This invoice has no page with text to teach from.</p>
        ) : image?.key !== pageKey ? (
          <p className="py-10 text-center text-sm text-muted">Loading the page…</p>
        ) : (
          // The page scrolls on its own, so the current field stays in view above it.
          <div ref={scroller} className="max-h-[58vh] overflow-y-auto border border-border">
            <div className="relative w-full select-none bg-white">
              <img src={image.url} alt={`Page ${index + 1} of the rate confirmation`} draggable={false} className="block w-full" />
              {page.segments.map((s, i) => {
                const isMarked = remembered.has(s) || spots.some((spot) => spot.page === index && spot.segment === s);
                return (
                  <button
                    key={i}
                    type="button"
                    title={s.text}
                    aria-label={s.text}
                    aria-pressed={isMarked}
                    disabled={saving || done}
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
            </div>
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border px-4 py-2 text-sm text-muted2 hover:border-accent hover:text-accent"
          >
            {done ? 'Finish' : 'Close'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
