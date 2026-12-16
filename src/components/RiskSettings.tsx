/** Risk scoring settings: which parameters count, their weights and thresholds, the classifications. Saved as a new version. */
import { useMemo, useState } from 'react';
import { resetRiskConfig, saveRiskConfig, type ConfigReply } from '@/lib/brokerRiskApi';
import { PARAM_CATALOG, PARAM_KEYS, validateConfig, type RiskConfig } from '@/lib/riskScoring';

const FAINT = 'border-[rgba(128,128,128,0.16)]';
const input = 'w-20 rounded border border-border bg-surface px-1.5 py-0.5 text-right text-[12px] tabular-nums text-ink disabled:opacity-60';
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

export function RiskSettings({ reply, onSaved }: { reply: ConfigReply; onSaved: (r: ConfigReply) => void }) {
  const [draft, setDraft] = useState<RiskConfig>(() => JSON.parse(JSON.stringify(reply.config)));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const ro = !reply.canManage;
  const errors = useMemo(() => validateConfig(draft), [draft]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(reply.config);
  const weightSum = PARAM_KEYS.filter((k) => draft.params[k].enabled).reduce((t, k) => t + (Number(draft.params[k].weight) || 0), 0);

  const setParam = (k: (typeof PARAM_KEYS)[number], patch: Partial<RiskConfig['params'][typeof k]>) => {
    setSaved(false);
    setDraft((d) => ({ ...d, params: { ...d.params, [k]: { ...d.params[k], ...patch } } }));
  };
  const num = (v: string) => (v.trim() === '' ? NaN : Number(v));
  const run = async (work: () => Promise<ConfigReply>, after: (r: ConfigReply) => void) => {
    setBusy(true);
    setError(null);
    try {
      const r = await work();
      onSaved(r);
      setDraft(JSON.parse(JSON.stringify(r.config)));
      after(r);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {ro && <p className="rounded-lg border border-border bg-panel px-3 py-2 text-xs text-muted">You can view how risk is calculated. Only platform admins and the collections team can change it.</p>}
      <p className="text-xs text-muted">
        Each parameter turns what we know about a broker into 0 to 100 (100 = best). The score is the weighted average of the parameters that are on and have data. These rules are shared by every account. Current version: <b className="text-ink">{reply.version}</b>.
      </p>

      <div className="rounded-xl border border-border">
        {PARAM_KEYS.map((k, i) => {
          const spec = PARAM_CATALOG[k];
          const p = draft.params[k];
          return (
            <div key={k} className={`px-3 py-2 ${i > 0 ? `border-t ${FAINT}` : ''} ${p.enabled ? '' : 'opacity-60'}`}>
              <div className="flex items-center gap-3">
                <label className="flex min-w-0 flex-1 items-center gap-2 text-[13px] font-medium text-ink">
                  <input type="checkbox" disabled={ro} checked={p.enabled} onChange={(e) => setParam(k, { enabled: e.target.checked })} />
                  <span className="truncate">{spec.label}</span>
                </label>
                <label className="flex items-center gap-1 text-[12px] text-muted">
                  Weight
                  <input className={input} disabled={ro || !p.enabled} value={Number.isNaN(p.weight) ? '' : p.weight} onChange={(e) => setParam(k, { weight: num(e.target.value) })} />%
                </label>
              </div>
              <p className="mt-0.5 text-[11px] text-muted">{spec.description}</p>
              {p.enabled && (
                <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
                  {spec.thresholds.map((t) => (
                    <label key={t.key} className="flex items-center gap-1 text-[11px] text-muted">
                      {t.label}
                      <input className={input} disabled={ro} value={Number.isNaN(p.thresholds[t.key]) ? '' : p.thresholds[t.key]} onChange={(e) => setParam(k, { thresholds: { ...p.thresholds, [t.key]: num(e.target.value) } })} />
                      {t.unit}
                    </label>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        <div className={`flex items-center justify-between border-t ${FAINT} px-3 py-2 text-[12px]`}>
          <span className="text-muted">Total of the enabled weights</span>
          <span className={`font-semibold tabular-nums ${Math.abs(weightSum - 100) < 0.01 ? 'text-green' : 'text-red'}`}>{Math.round(weightSum * 100) / 100}%</span>
        </div>
      </div>

      <div className="rounded-xl border border-border px-3 py-2">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-label">Risk classifications</div>
        {draft.classifications.map((c, i) => (
          <div key={c.key} className="mt-1 flex items-center gap-2 text-[12px]">
            <input
              className="w-40 rounded border border-border bg-surface px-1.5 py-0.5 text-ink disabled:opacity-60"
              disabled={ro}
              value={c.label}
              onChange={(e) => { setSaved(false); setDraft((d) => ({ ...d, classifications: d.classifications.map((x, n) => (n === i ? { ...x, label: e.target.value } : x)) })); }}
            />
            <span className="text-muted">from score</span>
            <input
              className={input}
              disabled={ro || i === draft.classifications.length - 1}
              value={Number.isNaN(c.min) ? '' : c.min}
              onChange={(e) => { setSaved(false); setDraft((d) => ({ ...d, classifications: d.classifications.map((x, n) => (n === i ? { ...x, min: num(e.target.value) } : x)) })); }}
            />
          </div>
        ))}
      </div>

      <div className="grid gap-2 rounded-xl border border-border px-3 py-2 text-[12px] text-muted sm:grid-cols-3">
        <label className="flex items-center gap-1">Minimum data coverage<input className={input} disabled={ro} value={Number.isNaN(draft.minCoverage) ? '' : draft.minCoverage} onChange={(e) => { setSaved(false); setDraft((d) => ({ ...d, minCoverage: num(e.target.value) })); }} />%</label>
        <label className="flex items-center gap-1">Volume window<input className={input} disabled={ro} value={Number.isNaN(draft.volumeWindowDays) ? '' : draft.volumeWindowDays} onChange={(e) => { setSaved(false); setDraft((d) => ({ ...d, volumeWindowDays: num(e.target.value) })); }} />days</label>
        <label className="flex items-center gap-1">Claim categories
          <input className="min-w-0 flex-1 rounded border border-border bg-surface px-1.5 py-0.5 text-ink disabled:opacity-60" disabled={ro} value={draft.claimCategories.join(', ')} onChange={(e) => { setSaved(false); setDraft((d) => ({ ...d, claimCategories: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })); }} />
        </label>
      </div>

      {errors.length > 0 && dirty && <ul className="text-xs text-red">{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
      {error && <p className="text-xs text-red">{error}</p>}
      {saved && <p className="text-xs text-green">Saved as version {reply.version}. Scores use it from now on.</p>}
      {!ro && (
        <div className="flex flex-wrap items-center gap-2">
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed (optional)" maxLength={200} className="min-w-0 flex-1 rounded border border-border bg-surface px-2 py-1 text-[12px] text-ink" />
          <button type="button" disabled={busy || !dirty || errors.length > 0} onClick={() => run(() => saveRiskConfig(draft, note), () => { setNote(''); setSaved(true); })} className="rounded bg-accent px-3 py-1 text-[12px] font-semibold text-white disabled:opacity-50">Save new version</button>
          <button type="button" disabled={busy || !dirty} onClick={() => setDraft(JSON.parse(JSON.stringify(reply.config)))} className="rounded border border-border px-3 py-1 text-[12px] text-ink disabled:opacity-50">Discard changes</button>
          <button type="button" disabled={busy} onClick={() => window.confirm('Restore the default settings? They are saved as a new version; the earlier versions are kept.') && run(() => resetRiskConfig(), () => setSaved(true))} className="rounded border border-border px-3 py-1 text-[12px] text-ink disabled:opacity-50">Restore defaults</button>
        </div>
      )}

      <details className="text-xs text-muted">
        <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wider text-label">Version history</summary>
        <ul className="mt-1">
          {reply.versions.map((v) => (
            <li key={v.version} className="py-0.5">v{v.version} · {new Date(v.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })} · {v.by || 'unknown'}{v.note ? ` · ${v.note}` : ''}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}
