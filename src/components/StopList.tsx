/** A load's stops in full, and the notice for stops that need more paperwork. */
import { LABEL_NAME, labelSummary, TAUGHT_LABELS, type LabelExample, type PageLabel } from '@/lib/pageLabels';
import type { PdfPage, Stop } from '@/lib/rateCon';
import { retailerOf, type ExtraDocuments } from '@/lib/stopDetails';
import { showDate } from '@/lib/stopTimes';
import { paperworkNotes, type Paperwork } from '@/lib/paperwork';

const chipTone: Record<PageLabel, string> = {
  Invoice: 'border-border text-muted',
  RC: 'border-accent text-accent',
  BOL: 'border-green text-green',
  POD: 'border-green text-green',
  Scan: 'border-yellow text-yellow',
  Other: 'border-border text-muted',
};

/** One page's kind as a small tag: RC, BOL, Scan… */
export function PageTag({ label }: { label: PageLabel }) {
  return (
    <span title={LABEL_NAME[label]} className={`inline-block rounded-sm border px-1 text-[10px] font-semibold leading-4 ${chipTone[label]}`}>
      {label}
    </span>
  );
}

/**
 * The page's kind, which the person can change: what they choose is learned, so pages with the same headings
 * and field labels get it next time.
 */
export function PageLabelPicker({ label, disabled, onPick }: { label: PageLabel; disabled?: boolean; onPick: (label: PageLabel) => void }) {
  // A scan has no text to learn from, so it can only be labelled once it was read.
  const options = label === 'Scan' ? [label] : TAUGHT_LABELS;
  return (
    <label className="flex items-center gap-1" title="What is this page? Your answer is learned.">
      <span className="text-muted">This is</span>
      <select
        aria-label="What this page is"
        value={label}
        disabled={disabled || label === 'Scan'}
        onChange={(e) => onPick(e.target.value as PageLabel)}
        className={`rounded-sm border bg-panel px-1 py-0.5 text-[11px] font-semibold ${chipTone[label]}`}
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {o === 'Scan' ? 'Scan (not read)' : `${o} · ${LABEL_NAME[o]}`}
          </option>
        ))}
      </select>
    </label>
  );
}

/** How many pages of each kind an invoice's documents hold, with their page numbers in the packet. */
export function PageMarks({ pages, taught }: { pages: PdfPage[]; taught?: { examples: LabelExample[]; broker: string } }) {
  const marks = labelSummary(pages, taught);
  if (marks.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
      {marks.map((m) => (
        <span key={m.label} className="inline-flex items-center gap-1" title={`${LABEL_NAME[m.label]}: page ${m.numbers.join(', ')} of the packet`}>
          <PageTag label={m.label} />
          <span className="tabular-nums">{m.count === 1 ? `p${m.numbers[0]}` : `${m.count} pages`}</span>
        </span>
      ))}
    </div>
  );
}

/** What the rate con and the BOL say about each other. */
export function PaperworkNote({ work }: { work: Paperwork }) {
  const notes = paperworkNotes(work);
  if (notes.length === 0) return null;
  const tone = { ok: 'text-green', warn: 'text-yellow', muted: 'text-muted' } as const;
  return (
    <div className="space-y-0.5 text-xs">
      {notes.map((n) => (
        <div key={n.text} className={`break-words ${tone[n.tone]}`}>
          {n.tone === 'ok' ? '✓' : n.tone === 'warn' ? '!' : '·'} {n.text}
        </div>
      ))}
    </div>
  );
}

const kindName = { pickup: 'Pickup', delivery: 'Delivery' } as const;

/** Each stop with its facility, street, city and zip, numbered when there are several of a kind. */
export function StopList({
  stops,
  taught = [],
  actions,
}: {
  stops: Stop[];
  taught?: string[];
  /** Buttons shown under each stop. */
  actions?: (stop: Stop) => React.ReactNode;
}) {
  return (
    <ol className="space-y-2">
      {stops.map((stop, index) => {
        const retailer = retailerOf(stop);
        const several = stops.filter((s) => s.type === stop.type).length > 1;
        const number = stops.slice(0, index + 1).filter((s) => s.type === stop.type).length;
        return (
          <li key={`${index}:${stop.type}:${stop.place}`} className="flex items-start gap-2 text-xs">
            <span
              className={`${stop.type === 'pickup' ? 'tag-due' : 'tag-closed'} w-11 shrink-0 justify-center !px-0`}
              title={`${kindName[stop.type]}${several ? ` ${number}` : ''}`}
            >
              {stop.type === 'pickup' ? 'PU' : 'DEL'}
              {several ? ` ${number}` : ''}
            </span>
            <span className="min-w-0 break-words text-ink">
              {stop.name && <span className="block font-semibold">{stop.name}</span>}
              {stop.address && <span className="block">{stop.address}</span>}
              <span className="block">
                {stop.place} <span className="text-muted">{stop.zip}</span>
                {taught.includes(stop.type) && (
                  <span className="ml-1.5 border border-border px-1 text-[9px] text-accent">taught</span>
                )}
              </span>
              {!stop.name && !stop.address && <span className="block text-muted">Name and street not read</span>}
              {(stop.date || stop.time) && (
                <span className="block text-muted">{[stop.date && showDate(stop.date), stop.time].filter(Boolean).join(' · ')}</span>
              )}
              {stop.refs && stop.refs.length > 0 && (
                <span className="block break-all text-muted">{stop.refs.slice(0, 4).map((r) => `${r.label} ${r.value}`).join(' · ')}</span>
              )}
              {retailer && <span className="block font-semibold text-yellow">⚠ {retailer}: additional documents</span>}
              {actions && <span className="mt-0.5 flex flex-wrap gap-x-3">{actions(stop)}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function ExtraDocumentsNote({ docs }: { docs: ExtraDocuments }) {
  const required = [...new Set(docs.stops.map((s) => `${s.retailer} ${s.type}`))];
  if (required.length === 0 && docs.mentioned.length === 0) return null;
  return (
    <div role="alert" className="border border-[var(--color-yellow)] px-2 py-1 text-xs text-yellow">
      {required.length > 0 && <div className="font-semibold">⚠ Additional documents required: {required.join(', ')}</div>}
      {docs.mentioned.length > 0 && (
        <div>
          A {docs.mentioned.join(' and ')} facility is written on the rate con: check whether additional documents are needed.
        </div>
      )}
    </div>
  );
}
