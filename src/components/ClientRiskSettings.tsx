import { useState } from 'react';
import { Modal } from '@/components/Modal';
import {
  DEFAULT_RISK_WEIGHTS,
  RISK_WEIGHT_DEFS,
  getRiskWeights,
  saveRiskWeights,
  type RiskWeights,
} from '@/lib/clientRiskWeights';

const GROUPS = ['Insurance & safety', 'Money owed', 'Activity', 'Client status', 'Levels'] as const;

/** Edit the points behind the client risk score. Saved in this browser. */
export function ClientRiskSettings({ open, onClose }: { open: boolean; onClose: () => void }) {
  // Mounted only while open, so the fields always start from the saved points.
  return open ? <RiskSettingsDialog onClose={onClose} /> : null;
}

function RiskSettingsDialog({ onClose }: { onClose: () => void }) {
  const [draft, setDraft] = useState<Record<string, string>>(() => toDraft(getRiskWeights()));
  const open = true;

  const dirty = RISK_WEIGHT_DEFS.some((d) => Number(draft[d.key]) !== getRiskWeights()[d.key]);
  const invalid = RISK_WEIGHT_DEFS.some((d) => draft[d.key].trim() === '' || !Number.isFinite(Number(draft[d.key])));

  const save = () => {
    saveRiskWeights(fromDraft(draft));
    onClose();
  };

  return (
    <Modal open={open} onClose={onClose} title="Client risk points" panelClassName="panel-surface rounded-xl p-5 w-[560px] max-w-[95vw] max-h-[88vh] flex flex-col">
      <p className="mb-3 text-xs text-muted">
        Points added to a client&apos;s 0 to 100 risk score for each signal. Use a negative number to lower the score. Saved in this browser.
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        {GROUPS.map((g) => (
          <div key={g} className="mb-3">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-[0.05em] text-label">{g}</div>
            {RISK_WEIGHT_DEFS.filter((d) => d.group === g).map((d) => (
              <label key={d.key} className="flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-[13px] hover:bg-[var(--color-row-hover)]">
                <span className="min-w-0 text-ink">{d.label}</span>
                <span className="flex flex-shrink-0 items-center gap-2">
                  {Number(draft[d.key]) !== DEFAULT_RISK_WEIGHTS[d.key] && <span className="text-[10px] text-muted">default {DEFAULT_RISK_WEIGHTS[d.key]}</span>}
                  <input
                    type="number"
                    inputMode="numeric"
                    step={1}
                    value={draft[d.key]}
                    onChange={(e) => setDraft((p) => ({ ...p, [d.key]: e.target.value }))}
                    className="w-20 rounded-md border border-border bg-surface px-2 py-1 text-right text-[13px] tabular-nums text-ink"
                  />
                </span>
              </label>
            ))}
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setDraft(toDraft(DEFAULT_RISK_WEIGHTS))}
          className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted2 hover:text-ink"
        >
          Reset to defaults
        </button>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted2 hover:text-ink">
            Cancel
          </button>
          <button type="button" onClick={save} disabled={!dirty || invalid} className="btn-primary rounded-lg px-3.5 py-1.5 text-xs disabled:opacity-50">
            Save
          </button>
        </div>
      </div>
    </Modal>
  );
}

function toDraft(w: RiskWeights): Record<string, string> {
  return Object.fromEntries(RISK_WEIGHT_DEFS.map((d) => [d.key, String(w[d.key])]));
}
function fromDraft(d: Record<string, string>): RiskWeights {
  return Object.fromEntries(RISK_WEIGHT_DEFS.map((x) => [x.key, Number(d[x.key])])) as RiskWeights;
}
