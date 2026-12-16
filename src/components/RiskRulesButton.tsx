/** "How risk is calculated": the scoring rules every account shares, opened from the top right of the Brokers page. */
import { useState } from 'react';
import { Modal } from '@/components/Modal';
import { RiskSettings } from '@/components/RiskSettings';
import { loadRiskConfig, type ConfigReply } from '@/lib/brokerRiskApi';

export function RiskRulesButton() {
  const [open, setOpen] = useState(false);
  const [config, setConfig] = useState<ConfigReply | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = () => {
    setOpen(true);
    setConfig(null);
    setError(null);
    loadRiskConfig().then(setConfig, (e) => setError(e instanceof Error ? e.message : 'Could not read the settings.'));
  };

  return (
    <>
      <button type="button" onClick={show} className="ml-auto rounded-lg border border-border bg-panel px-3 py-1.5 text-[12px] font-medium text-ink hover:border-accent hover:text-accent">
        How risk is calculated
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="How risk is calculated" panelClassName="panel-surface rounded-xl p-5 w-[760px] max-w-[95vw] max-h-[86vh] overflow-auto">
        {error && <p className="text-sm text-red">{error}</p>}
        {!error && !config && <p className="text-sm text-muted">Reading the settings…</p>}
        {config && <RiskSettings key={config.version} reply={config} onSaved={setConfig} />}
      </Modal>
    </>
  );
}
