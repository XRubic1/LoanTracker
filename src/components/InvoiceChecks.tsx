/**
 * The daily check of a batch as one checklist per invoice: the system against the rate confirmation (broker, carrier,
 * amount, load number), the broker checks, and the BOL against the rate con. Each line ends in PASSED, FAILED, LOOK or
 * NO DATA. A line opens nowhere: what failed is written under it.
 */
import { useState } from 'react';
import type { BolReport } from '@/lib/bolCheck';
import { buildChecklist, countChecks, type CheckRow, type CheckSection, type CheckStatus, type InvoiceFacts, type Knowledge } from '@/lib/invoiceChecklist';
import { BolDetails, Report } from '@/components/BolDetails';

const FAINT = 'border-[rgba(128,128,128,0.16)]';

const BADGE: Record<CheckStatus, { text: string; cls: string }> = {
  pass: { text: 'GOOD ✓', cls: 'bg-green/15 text-green' },
  fail: { text: 'BAD ✗', cls: 'bg-red/15 text-red' },
  look: { text: 'LOOK !', cls: 'bg-yellow/15 text-yellow' },
  info: { text: 'INFO', cls: 'bg-border text-muted' },
  nodata: { text: 'NO DATA', cls: 'bg-border text-muted' },
};

function Pill({ status }: { status: CheckStatus }) {
  const b = BADGE[status];
  return <span className={`inline-block min-w-[3.9rem] rounded px-1.5 py-px text-center text-[10px] font-semibold tracking-wide ${b.cls}`}>{b.text}</span>;
}

function Row({ row, two, onApprove }: { row: CheckRow; two: boolean; onApprove?: (domain: string) => void }) {
  return (
    <div className={`border-t ${FAINT} px-3 py-0.5`}>
      <div className="grid grid-cols-[9.5rem_1fr_1fr_4.6rem] items-center gap-x-3 text-[11px] leading-5">
        <span className={row.status === 'nodata' ? 'text-muted' : 'text-ink'}>{row.label}</span>
        {two ? (
          <>
            <span className="truncate text-ink" title={row.left}>{row.left ?? <span className="text-muted">–</span>}</span>
            {row.action && onApprove ? (
              <span>
                <button type="button" title={row.action.title} onClick={() => onApprove(row.action!.domain)} className="rounded border border-accent px-2 py-px text-[10px] font-semibold text-accent hover:bg-accent/10">
                  {row.action.label} {row.action.domain}
                </button>
              </span>
            ) : (
              <span className="truncate text-ink" title={row.right}>{row.right ?? <span className="text-muted">–</span>}</span>
            )}
          </>
        ) : (
          <span className="col-span-2 truncate text-muted" title={row.detail}>{row.detail ?? ''}</span>
        )}
        <span className="text-right">
          <Pill status={row.status} />
        </span>
      </div>
      {two && row.detail && row.status !== 'pass' && (
        <p className={`pb-0.5 pl-[10.25rem] text-[11px] leading-4 ${row.status === 'fail' ? 'text-red' : row.status === 'look' ? 'text-yellow' : 'text-muted'}`}>{row.detail}</p>
      )}
    </div>
  );
}

function Section({ s, onApprove }: { s: CheckSection; onApprove?: (domain: string) => void }) {
  const two = s.columns[0] !== '';
  const bad = s.rows.filter((r) => r.status === 'fail').length;
  return (
    <section className={`border-t ${FAINT}`}>
      <div className="grid grid-cols-[9.5rem_1fr_1fr_4.6rem] items-center gap-x-3 bg-surface/50 px-3 py-0.5 text-[10px] uppercase tracking-wider text-muted">
        <span className="font-semibold text-label">{s.title}</span>
        <span>{two ? (s.columns[0] === 'System' ? 'System' : s.columns[0]) : ''}</span>
        <span>{two ? (s.columns[1] === 'Rate con' ? 'AI (rate con)' : s.columns[1]) : ''}</span>
        <span className="text-right normal-case tracking-normal">{bad ? <span className="text-red">{bad} bad</span> : ''}</span>
      </div>
      {s.rows.map((r) => (
        <Row key={r.label} row={r} two={two || r.left != null || r.right != null} onApprove={onApprove} />
      ))}
    </section>
  );
}

export function InvoiceChecks({
  checks,
  reports,
  knowledge,
  onApprove,
}: {
  checks: InvoiceFacts[];
  reports: BolReport[];
  /** What has been learned about the brokers' domains and decisions, shown next to each invoice's rate con domains. */
  knowledge?: Knowledge;
  /** Redraw when what was learned changed. */
  version?: number;
  /** One click on a domain: it is the broker's own. */
  onApprove?: (facts: InvoiceFacts, domain: string) => void | Promise<void>;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [how, setHow] = useState<Set<string>>(new Set());
  const [showGood, setShowGood] = useState(false);
  // Results saved before the checklist existed only have the BOL check.
  if (checks.length === 0) return <BolDetails reports={reports} />;
  const flip = (set: Set<string>, no: string, put: (s: Set<string>) => void) => {
    const next = new Set(set);
    if (!next.delete(no)) next.add(no);
    put(next);
  };
  const byNo = new Map(reports.map((r) => [r.invoiceNo, r]));
  const items = checks
    .map((f) => {
      const sections = buildChecklist(f, byNo.get(f.invoiceNo), knowledge);
      const rows = sections.flatMap((x) => x.rows);
      return { f, sections, counts: countChecks(sections), bad: rows.filter((r) => r.status === 'fail'), look: rows.filter((r) => r.status === 'look') };
    })
    .sort((a, b) => b.counts.fail - a.counts.fail || b.counts.look - a.counts.look);
  const failing = items.filter((i) => i.bad.length > 0).length;
  const looking = items.filter((i) => i.bad.length === 0 && i.look.length > 0).length;
  const good = items.length - failing - looking;
  const shown = items.filter((i) => showGood || i.bad.length > 0 || i.look.length > 0);
  return (
    <details className={`border-t ${FAINT}`} open={failing + looking > 0}>
      <summary className="cursor-pointer px-4 py-1.5 text-xs text-accent">
        Checklist · {items.length} invoice{items.length === 1 ? '' : 's'}
        {failing ? ` · ${failing} problem${failing === 1 ? '' : 's'}` : ''}
        {looking ? ` · ${looking} to look at` : ''}
        {failing + looking === 0 ? ' · all good' : ''}
      </summary>
      <div>
        <div className="grid grid-cols-[4.5rem_4.2rem_11rem_1fr] gap-x-2 px-4 py-0.5 text-[10px] uppercase tracking-wider text-muted">
          <span>Result</span>
          <span>Invoice</span>
          <span>Broker</span>
          <span>What is wrong</span>
        </div>
        {shown.map(({ f, sections, bad, look }) => {
          const isOpen = open.has(f.invoiceNo);
          const report = byNo.get(f.invoiceNo);
          const status: CheckStatus = bad.length ? 'fail' : look.length ? 'look' : 'pass';
          const names = [...bad, ...look].map((r) => r.label).join(', ');
          return (
            <div key={f.invoiceNo}>
              <button type="button" aria-expanded={isOpen} onClick={() => flip(open, f.invoiceNo, setOpen)} className={`grid w-full grid-cols-[4.5rem_4.2rem_11rem_1fr] items-center gap-x-2 border-t ${FAINT} px-4 py-0.5 text-left text-[11px] leading-5 hover:bg-surface`}>
                <span>
                  <span className={`inline-block min-w-[3.6rem] rounded px-1.5 py-px text-center text-[10px] font-semibold ${status === 'fail' ? 'bg-red/15 text-red' : status === 'look' ? 'bg-yellow/15 text-yellow' : 'bg-green/15 text-green'}`}>
                    {status === 'fail' ? 'PROBLEM' : status === 'look' ? 'LOOK' : 'OK'}
                  </span>
                </span>
                <span className="font-semibold tabular-nums text-ink">#{f.invoiceNo}</span>
                <span className="truncate text-ink">{f.broker}</span>
                <span className="truncate text-muted">{names || 'Everything matches'}</span>
              </button>
              {isOpen && (
                <div className="bg-surface/30 pb-1">
                  {sections.map((s) => <Section key={s.title} s={s} onApprove={onApprove ? (domain) => void onApprove(f, domain) : undefined} />)}
                  <div className={`flex gap-4 border-t ${FAINT} px-3 py-0.5 text-[11px]`}>
                    {report && (
                      <button type="button" className="text-accent underline" onClick={() => flip(how, f.invoiceNo, setHow)}>
                        {how.has(f.invoiceNo) ? 'hide how it was read' : 'how it was read'}
                      </button>
                    )}
                  </div>
                  {report && how.has(f.invoiceNo) && <Report r={report} />}
                </div>
              )}
            </div>
          );
        })}
        {good > 0 && (
          <button type="button" onClick={() => setShowGood(!showGood)} className={`w-full border-t ${FAINT} px-4 py-1 text-left text-[11px] text-accent`}>
            {showGood ? 'Hide' : 'Show'} {good} good invoice{good === 1 ? '' : 's'}
          </button>
        )}
      </div>
    </details>
  );
}
