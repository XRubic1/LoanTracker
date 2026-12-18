/** The AI check as shown beside the paperwork: one short line per check, every value a chip that opens the page it was read from. */
import { useState, type ReactNode } from 'react';
import { ModelPickers } from '@/components/ModelPicker';
import { CheckLog } from '@/components/CheckLog';
import { formatCost } from '@/lib/aiCost';
import type { LogStep } from '@/lib/checkLog';
import type { PolicyResult, RateConRead } from '@/lib/policies';
import { type MarkKind, type PageKind } from '@/lib/reviewPages';

export interface CheckPage {
  key: string;
  file: string;
  page: number;
  kind: PageKind;
}

export interface DoneCheck {
  at: number;
  cost?: number;
  results: PolicyResult[];
  pages: CheckPage[];
  model: string;
  reader: string;
  rateCon: RateConRead | null;
  log: LogStep[];
}

const normal = (s: string) => s.toLowerCase().replace(/[\s,]+/g, '');
const KIND_NAME: Record<PageKind, string> = { rc: 'Rate con', bol: 'BOL', invoice: 'Invoice', other: 'Page' };
const ORDER = ['fail', 'unsure', 'pass'];

/** Where a value was read: the page that holds it (the hinted page first, then pages of the preferred kinds). */
function whereIs(value: string, pages: CheckPage[], text: Map<string, string>, prefer: PageKind[], hint?: CheckPage): CheckPage | undefined {
  const needle = normal(value);
  if (needle.length < 2) return hint;
  const holds = (p: CheckPage) => normal(text.get(p.key) ?? '').includes(needle);
  if (hint && holds(hint)) return hint;
  const ranked = [...pages].sort((a, b) => prefer.indexOf(a.kind) - prefer.indexOf(b.kind)).filter((p) => prefer.includes(p.kind) || prefer.length === 0);
  return ranked.find(holds) ?? pages.find(holds) ?? hint;
}

interface Props {
  done: DoneCheck | { busy: true } | { error: string } | null;
  waiting: boolean;
  canRun: boolean;
  allPages: CheckPage[];
  /** The text of every page by page key, for finding which page holds a value. */
  pageText: Map<string, string>;
  system: { load: string; billed: string };
  onRun: () => void;
  onClose: () => void;
  /** Open a page and flash the first mark of these kinds (or the one that holds `text`). */
  onOpen: (page: CheckPage, kinds?: MarkKind[], text?: string) => void;
  /** Go to the next page that has this kind of mark. */
  onKind: (kind: MarkKind) => void;
  onHold: () => void;
}

export function AiCheck({ done, waiting, canRun, allPages, pageText, system, onRun, onClose, onOpen, onKind, onHold }: Props) {
  const ready = done && 'results' in done ? done : null;
  const failed = ready?.results.filter((r) => r.status === 'fail') ?? [];
  return (
    <aside className="w-80 shrink-0 space-y-2 overflow-y-auto border-l border-border bg-panel p-2 text-xs" aria-label="AI check">
      <div className="flex items-center gap-1.5">
        <span className="flex-1 text-sm font-semibold text-ink">AI check</span>
        <button type="button" className="border border-border px-2 py-0.5 text-[11px] text-ink hover:border-accent disabled:opacity-40" disabled={!canRun || (!!done && 'busy' in done)} onClick={onRun}>{done ? 'Check again' : 'Check'}</button>
        <button type="button" className="px-1 text-muted hover:text-red" aria-label="Close the AI check" onClick={onClose}>✕</button>
      </div>
      <details className="text-[10px]">
        <summary className="cursor-pointer text-muted hover:text-ink">AI models{ready?.model ? ` · ${ready.reader} → ${ready.model}` : ''}</summary>
        <div className="mt-1"><ModelPickers /></div>
      </details>
      {!done && <p className="text-muted">{waiting ? 'Waiting for the documents…' : 'Not checked yet.'}</p>}
      {done && 'busy' in done && <p className="text-muted" role="status">Reading the pages…</p>}
      {done && 'error' in done && <p className="text-red">{done.error}</p>}
      {ready && (
        <>
          {failed.length > 0 && (
            <button type="button" className="w-full rounded border border-red px-2 py-1 font-semibold text-red hover:bg-red/10" onClick={onHold}>
              Put on hold: {failed.length} problem{failed.length === 1 ? '' : 's'}
            </button>
          )}
          {ready.rateCon && <RateConRead rc={ready.rateCon} {...{ allPages, pageText, system, onOpen, onKind }} />}
          <Checks done={ready} allPages={allPages} pageText={pageText} onOpen={onOpen} />
          <CheckLog steps={ready.log} />
          <p className="text-[10px] text-muted">
            Checked {new Date(ready.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} · {ready.cost != null ? `about ${formatCost(ready.cost)}` : 'cost unknown'} · the AI can be wrong
          </p>
        </>
      )}
    </aside>
  );
}

/** A value you can click: the value, and where it came from. */
function Chip({ label, value, source, tone, title, onClick }: { label?: string; value: string; source?: string; tone?: 'bad' | 'plain'; title?: string; onClick?: () => void }) {
  const body: ReactNode = (
    <>
      {label && <span className="text-muted">{label} </span>}
      <span className="font-semibold text-ink">{value}</span>
      {source && <span className="text-muted"> · {source}</span>}
    </>
  );
  const box = `inline-flex max-w-full items-baseline rounded border px-1.5 py-px text-left leading-snug ${tone === 'bad' ? 'border-red/60 bg-red/10' : 'border-border bg-surface'}`;
  if (!onClick) return <span className={`${box} break-words`}>{body}</span>;
  return (
    <button type="button" onClick={onClick} title={title ?? 'Show where it was read'} className={`${box} break-words hover:border-accent`}>
      <span className="min-w-0 break-words">{body}</span>
    </button>
  );
}

function RateConRead({ rc, allPages, pageText, system, onOpen, onKind }: { rc: RateConRead } & Pick<Props, 'allPages' | 'pageText' | 'system' | 'onOpen' | 'onKind'>) {
  const rcPages = allPages.filter((p) => p.kind === 'rc');
  const rows: { name: string; kind: MarkKind; values: string[]; extra?: ReactNode }[] = [
    { name: 'Load #', kind: 'load', values: [rc.load], extra: system.load && normal(system.load) !== normal(rc.load) ? <Chip label="System" value={system.load} tone="bad" title="The system has a different load number" onClick={() => onKind('load')} /> : null },
    { name: 'Rate', kind: 'amount', values: [rc.rate], extra: system.billed ? <Chip label="Billed" value={system.billed} source="System" onClick={() => onKind('billed')} /> : null },
    { name: 'Carrier', kind: 'carrier', values: [rc.carrier] },
    { name: 'Broker', kind: 'broker', values: [rc.broker] },
    { name: 'Pickup', kind: 'stop', values: rc.pickups },
    { name: 'Delivery', kind: 'stop', values: rc.deliveries },
    ...(rc.terms.length ? [{ name: 'Terms', kind: 'policy' as MarkKind, values: rc.terms }] : []),
  ];
  return (
    <details open className="rounded border border-border">
      <summary className="cursor-pointer px-2 py-1 font-semibold text-ink">Rate con</summary>
      <dl className="space-y-1 px-2 pb-1.5">
        {rows.map((row) => (
          <div key={row.name} className="flex items-start gap-1.5">
            <dt className="w-11 shrink-0 pt-px text-muted">{row.name}</dt>
            <dd className="flex min-w-0 flex-1 flex-wrap gap-1">
              {row.values.filter(Boolean).length === 0 && <span className="text-muted">not found</span>}
              {row.values.filter(Boolean).map((v, i) => {
                const page = whereIs(row.kind === 'stop' ? v.split(/[,·]/)[0].trim() : v, rcPages, pageText, ['rc']) ?? (rcPages.length === 1 ? rcPages[0] : undefined);
                return (
                  <Chip
                    key={i}
                    value={v}
                    source={page ? `Rate con p${page.page}` : undefined}
                    onClick={() => (page ? onOpen(page, row.kind === 'stop' || row.kind === 'policy' ? undefined : [row.kind], v.split(/[,·]/)[0].trim()) : onKind(row.kind))}
                  />
                );
              })}
              {row.extra}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** Checks that say the same thing (same answer, same values) become one line. */
function groupResults(results: PolicyResult[]): PolicyResult[][] {
  const groups: PolicyResult[][] = [];
  for (const r of [...results].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))) {
    const sig = r.found.map((f) => normal(f.text)).sort().join('|');
    const twin = sig ? groups.find((g) => g[0].status === r.status && g[0].found.map((f) => normal(f.text)).sort().join('|') === sig) : undefined;
    if (twin) twin.push(r);
    else groups.push([r]);
  }
  return groups;
}

function Checks({ done, allPages, pageText, onOpen }: { done: DoneCheck } & Pick<Props, 'allPages' | 'pageText' | 'onOpen'>) {
  return (
    <ul className="space-y-1">
      {groupResults(done.results).map((group) => (
        <Line key={group.map((r) => r.policy.id).join('-')} group={group} done={done} allPages={allPages} pageText={pageText} onOpen={onOpen} />
      ))}
    </ul>
  );
}

function Line({ group, done, allPages, pageText, onOpen }: { group: PolicyResult[]; done: DoneCheck } & Pick<Props, 'allPages' | 'pageText' | 'onOpen'>) {
  const first = group[0];
  const bad = first.status === 'fail';
  const [open, setOpen] = useState(bad);
  const hint = first.picture ? done.pages[first.picture - 1] : undefined;
  const icon = bad ? '✗' : first.status === 'pass' ? '✓' : '?';
  const color = bad ? 'text-red' : first.status === 'pass' ? 'text-green' : 'text-yellow';
  const details = [...new Set(group.map((r) => r.detail).filter(Boolean))];
  return (
    <li className={`rounded border px-2 py-1 ${bad ? 'border-red bg-red/10' : first.status === 'pass' ? 'border-border' : 'border-yellow bg-yellow/10'}`}>
      <div className="flex items-start gap-1.5">
        <span className={`w-3 shrink-0 text-center font-bold ${color}`}>{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-ink">{first.policy.title}{group.length > 1 && <span className="ml-1 font-normal text-muted">+{group.length - 1} same</span>}</div>
          {first.found.length > 0 && (
            <div className="mt-0.5 flex flex-wrap gap-1">
              {first.found.map((f, i) => {
                const page = whereIs(f.text, allPages, pageText, ['bol', 'other', 'rc', 'invoice'], hint);
                return (
                  <Chip
                    key={i}
                    label={f.label || undefined}
                    value={f.text}
                    source={page ? `${KIND_NAME[page.kind]} p${page.page}` : undefined}
                    title={page ? `${page.file} · page ${page.page}` : 'No page to show'}
                    onClick={page ? () => onOpen(page, ['policy'], f.text) : undefined}
                  />
                );
              })}
            </div>
          )}
          {first.found.length === 0 && hint && (
            <button type="button" className="mt-0.5 text-accent hover:underline" onClick={() => onOpen(hint)}>{KIND_NAME[hint.kind]} p{hint.page}</button>
          )}
          {open && (
            <div className="mt-1 space-y-0.5 text-muted">
              {group.length > 1 && <div>{group.map((r) => r.policy.title).join(' · ')}</div>}
              {details.map((d, i) => <div key={i}>{d}</div>)}
            </div>
          )}
        </div>
        {details.length > 0 && (
          <button type="button" className="shrink-0 px-0.5 text-muted hover:text-ink" aria-expanded={open} aria-label={open ? 'Hide details' : 'Show details'} onClick={() => setOpen((o) => !o)}>
            {open ? '▴' : '▾'}
          </button>
        )}
      </div>
    </li>
  );
}
