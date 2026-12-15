/**
 * Top of a broker's profile: the risk score and its movement (from the saved history) next to the operational status.
 * The two are separate on purpose: the status is set only by a person and the score never changes it.
 */
import { useEffect, useState } from 'react';
import { loadScoreHistory, loadStatusHistory, setBrokerStatus, type ScoredBroker, type ScoreHistoryEntry, type StatusHistoryEntry } from '@/lib/brokerRiskApi';
import { BROKER_STATUSES, movement, recommendation, STATUS_LABEL, type BrokerStatus } from '@/lib/brokerStatus';

const FAINT = 'border-[rgba(128,128,128,0.16)]';
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'never');
export const STATUS_TONE: Record<BrokerStatus, string> = {
  normal: 'bg-border text-muted',
  monitor: 'bg-yellow/15 text-yellow',
  restricted: 'bg-red/15 text-red',
  do_not_purchase: 'bg-red text-white',
};
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

export const MOVE_TEXT = { improving: '▲ improving', deteriorating: '▼ deteriorating', steady: '■ steady', unknown: '' } as const;
export const MOVE_TONE = { improving: 'text-green', deteriorating: 'text-red', steady: 'text-muted', unknown: 'text-muted' } as const;

function Sparkline({ entries }: { entries: ScoreHistoryEntry[] }) {
  const pts = [...entries].reverse().filter((e) => e.score !== null);
  if (pts.length < 2) return <p className="text-xs text-muted">The score history appears after two saved scores.</p>;
  const W = 300;
  const H = 70;
  const L = 22;
  const B = 14;
  const x = (i: number) => L + (i / (pts.length - 1)) * (W - L - 6);
  const y = (v: number) => 4 + (1 - v / 100) * (H - B - 4);
  const day = (iso: string) => new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-sm overflow-visible" role="img" aria-label="Score over time">
      {[0, 50, 100].map((v) => (
        <g key={v}>
          <line x1={L} x2={W - 6} y1={y(v)} y2={y(v)} stroke="rgba(128,128,128,0.25)" strokeDasharray="3 3" />
          <text x={L - 4} y={y(v) + 3} textAnchor="end" fontSize="9" fill="rgba(128,128,128,0.9)">{v}</text>
        </g>
      ))}
      <polyline points={pts.map((e, i) => `${x(i)},${y(e.score as number)}`).join(' ')} fill="none" stroke="currentColor" strokeWidth={2} className="text-accent" />
      {pts.map((e, i) => <circle key={e.id} cx={x(i)} cy={y(e.score as number)} r={2.5} fill="currentColor" className="text-accent"><title>{`${day(e.calculatedAt)}: ${e.score}`}</title></circle>)}
      <text x={L} y={H - 2} fontSize="9" fill="rgba(128,128,128,0.9)">{day(pts[0].calculatedAt)}</text>
      <text x={W - 6} y={H - 2} textAnchor="end" fontSize="9" fill="rgba(128,128,128,0.9)">{day(pts[pts.length - 1].calculatedAt)}</text>
    </svg>
  );
}

export function BrokerProfileTop({ broker, canManage, onChanged }: { broker: ScoredBroker; canManage: boolean; onChanged: () => void }) {
  const p = broker.profile;
  const [scoreHist, setScoreHist] = useState<ScoreHistoryEntry[] | null>(null);
  const [statusHist, setStatusHist] = useState<StatusHistoryEntry[] | null>(null);
  const [status, setStatus] = useState<BrokerStatus>(p.status);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    loadScoreHistory(broker.brokerKey).then((r) => live && setScoreHist(r.entries), () => live && setScoreHist([]));
    loadStatusHistory(broker.brokerKey).then((r) => live && setStatusHist(r.entries), () => live && setStatusHist([]));
    return () => {
      live = false;
    };
  }, [broker.brokerKey, p.status, p.lastCalculatedAt]);

  const move = movement(p.lastSavedScore, p.previousScore);
  const unsaved = broker.score !== null && (p.lastSavedScore === null || Math.abs(broker.score - p.lastSavedScore) >= 0.05);
  const hint = recommendation(broker.classification?.key, p.status);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await setBrokerStatus(broker.brokerKey, broker.brokerName, status, note);
      setNote('');
      onChanged();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <div className="rounded-lg border border-border bg-panel p-3">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-label">Risk score</div>
        <p className="text-[12px] text-muted">0 to 100. Higher means the broker pays more reliably.</p>
        <div className="mt-2 flex flex-wrap items-baseline gap-x-6 gap-y-1">
          <div><div className="text-[11px] text-muted">Now</div><div className="text-xl font-semibold tabular-nums text-ink">{broker.score ?? '–'}</div></div>
          <div><div className="text-[11px] text-muted">Before</div><div className="text-base tabular-nums text-muted">{p.previousScore ?? '–'}</div></div>
          <div>
            <div className="text-[11px] text-muted">Change</div>
            <div className={`text-sm font-medium ${MOVE_TONE[move.direction]}`}>{move.delta === null ? '–' : `${move.delta > 0 ? '+' : ''}${move.delta} ${MOVE_TEXT[move.direction]}`}</div>
          </div>
          <div><div className="text-[11px] text-muted">Last calculated</div><div className="text-[12px] text-ink">{when(p.lastCalculatedAt)}</div></div>
        </div>
        {unsaved && <p className="mt-1 text-[11px] text-yellow">The figures changed since the last saved score. “Recalculate &amp; save” records it.</p>}
        <div className="mt-3"><div className="mb-0.5 text-[11px] text-muted">Score over time</div><Sparkline entries={scoreHist ?? []} /></div>
        <details className="mt-1">
          <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wider text-label">Saved scores ({scoreHist?.length ?? 0})</summary>
          <ul className="mt-1 max-h-40 overflow-auto text-[11px] text-muted">
            {(scoreHist ?? []).map((e) => (
              <li key={e.id} className={`flex gap-2 border-t py-0.5 ${FAINT}`}>
                <span className="w-28 shrink-0 tabular-nums">{when(e.calculatedAt)}</span>
                <span className="w-24 shrink-0 text-ink">{e.previousScore ?? '–'} → {e.score ?? 'no score'}</span>
                <span>settings v{e.configVersion} · {e.trigger}</span>
              </li>
            ))}
          </ul>
        </details>
      </div>

      <div className="rounded-lg border border-border bg-panel p-3">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-label">Our decision on this broker</span>
          <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONE[p.status]}`}>{STATUS_LABEL[p.status]}</span>
        </div>
        <p className="mt-0.5 text-[11px] text-muted">
          Chosen by a person, never by the score{p.statusChangedAt ? ` · ${when(p.statusChangedAt)} by ${p.statusChangedBy || 'unknown'}` : ''}{p.statusNote ? ` · “${p.statusNote}”` : ''}. The score never changes it.
        </p>
        {hint && <p className="mt-1 rounded bg-yellow/10 px-2 py-1 text-[11px] text-yellow">{hint}</p>}
        {canManage ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <select value={status} onChange={(e) => setStatus(e.target.value as BrokerStatus)} className="rounded border border-border bg-surface px-2 py-1 text-[12px] text-ink">
              {BROKER_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason (optional)" maxLength={500} className="min-w-0 flex-1 rounded border border-border bg-surface px-2 py-1 text-[12px] text-ink" />
            <button type="button" disabled={busy || (status === p.status && !note.trim())} onClick={save} className="rounded bg-accent px-3 py-1 text-[12px] font-semibold text-white disabled:opacity-50">Save status</button>
          </div>
        ) : (
          <p className="mt-2 text-[11px] text-muted">Only the team owner can change the status.</p>
        )}
        {error && <p className="mt-1 text-xs text-red">{error}</p>}
        <details className="mt-2">
          <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wider text-label">Status history ({statusHist?.length ?? 0})</summary>
          <ul className="mt-1 max-h-32 overflow-auto text-[11px] text-muted">
            {(statusHist ?? []).map((e, i) => (
              <li key={i} className={`border-t py-0.5 ${FAINT}`}>{when(e.at)} · {STATUS_LABEL[e.previous] ?? e.previous} → <span className="text-ink">{STATUS_LABEL[e.status] ?? e.status}</span> · {e.by}{e.note ? ` · ${e.note}` : ''}</li>
            ))}
          </ul>
        </details>
      </div>
    </div>
  );
}
