/** Every broker one client works with, and a limit to set for each: the same client limits as on the Brokers tab. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { LIMITS_CHANGED } from '@/components/BrokerPortfolio';
import { Modal } from '@/components/Modal';
import { isOver, parseLimit } from '@/lib/brokerPortfolio';
import { loadAllLimits, removeClientLimit, saveClientLimit, type LimitSummary } from '@/lib/brokerPortfolioDb';
import { invoiceKeyOf } from '@/lib/invoiceKey';

export interface ClientBroker {
  name: string;
  /** What this client has open with the broker. */
  balance: number;
}

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

interface Line {
  key: string;
  name: string;
  balance: number;
  /** The limit saved for this client and broker; null when none. */
  limit: number | null;
}

export function ClientBrokerLimits({ open, onClose, clientName, accountId, brokers }: { open: boolean; onClose: () => void; clientName: string; accountId: number | null; brokers: ClientBroker[] }) {
  const [saved, setSaved] = useState<LimitSummary | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      setSaved(await loadAllLimits());
      setDrafts({});
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, []);

  useEffect(() => {
    if (open) void read();
  }, [open, read]);

  // The brokers seen for this client, plus any broker that already has a limit for it. A broker already on file keeps its stored key.
  const lines = useMemo<Line[]>(() => {
    if (!saved || accountId == null) return [];
    const stored = new Map<string, string>();
    for (const [key, name] of Object.entries(saved.names)) stored.set(invoiceKeyOf(name), key);
    const byKey = new Map<string, Line>();
    const add = (name: string, balance: number) => {
      const own = invoiceKeyOf(name);
      const key = stored.get(own) ?? own;
      if (!key) return;
      const hit = byKey.get(key);
      if (hit) hit.balance = Math.max(hit.balance, balance);
      else byKey.set(key, { key, name, balance, limit: null });
    };
    for (const b of brokers) add(b.name, b.balance);
    for (const l of saved.clientLimits) {
      if (l.accountId !== accountId) continue;
      if (!byKey.has(l.brokerKey)) byKey.set(l.brokerKey, { key: l.brokerKey, name: saved.names[l.brokerKey] ?? l.brokerKey, balance: 0, limit: l.limit });
      else byKey.get(l.brokerKey)!.limit = l.limit;
    }
    return [...byKey.values()].sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));
  }, [saved, brokers, accountId]);

  /** The lines whose typed value differs from what is saved. Nothing is written until Save is pressed. */
  const changes = lines.flatMap((l) => {
    const text = drafts[l.key];
    if (text === undefined) return [];
    const value = parseLimit(text);
    if (value !== undefined && (value === 0 ? null : value) === l.limit) return [];
    return [{ line: l, text, value }];
  });

  const save = async () => {
    if (accountId == null || changes.length === 0) return;
    const bad = changes.find((c) => c.value === undefined);
    if (bad) {
      setError(`${bad.line.name}: "${bad.text}" is not an amount.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      for (const { line, value } of changes) {
        if (value == null || value === 0) await removeClientLimit(line.key, accountId);
        else await saveClientLimit(line.key, line.name, accountId, clientName, value);
      }
      window.dispatchEvent(new Event(LIMITS_CHANGED));
      setDrafts({});
      onClose();
    } catch (e) {
      // Earlier lines may have been saved; read again so the window shows what is stored.
      setError(errText(e));
      await read();
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    setDrafts({});
    setError(null);
    onClose();
  };

  const withLimit = lines.filter((l) => l.limit != null).length;

  return (
    <Modal
      open={open}
      onClose={close}
      title={`Brokers · ${clientName}`}
      subtitle={lines.length ? `${lines.length} broker${lines.length === 1 ? '' : 's'}${withLimit ? ` · ${withLimit} with a limit` : ''}` : undefined}
      panelClassName="panel-surface rounded-2xl p-5 w-[640px] max-w-[95vw] max-h-[85vh] overflow-y-auto scrollable"
    >
      {accountId == null ? (
        <p className="text-sm text-muted">This client has no portal login, so its brokers are not known.</p>
      ) : !saved && !error ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : lines.length === 0 ? (
        <p className="text-sm text-muted">No brokers found for this client.</p>
      ) : (
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr className="text-[10px] font-semibold uppercase tracking-widest text-label">
              <th className="py-1 text-left">Broker</th>
              <th className="py-1 text-right">Open</th>
              <th className="py-1 pl-3 text-right">Limit</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const draft = drafts[l.key];
              const over = isOver(l.balance, l.limit);
              return (
                <tr key={l.key} className="border-t border-[rgba(128,128,128,0.16)]">
                  <td className="max-w-[260px] truncate py-1.5 text-ink" title={l.name}>
                    {l.name}
                  </td>
                  <td className={`py-1.5 text-right ${over ? 'font-semibold text-red' : 'text-muted2'}`}>{l.balance > 0 ? usd(l.balance) : '—'}</td>
                  <td className="py-1.5 pl-3 text-right">
                    <input
                      inputMode="decimal"
                      placeholder="No limit"
                      disabled={busy}
                      value={draft ?? (l.limit == null ? '' : String(l.limit))}
                      onChange={(e) => setDrafts((d) => ({ ...d, [l.key]: e.target.value }))}
                      onKeyDown={(e) => e.key === 'Enter' && void save()}
                      aria-label={`Limit for ${l.name}`}
                      className={`w-28 rounded-lg border bg-surface px-2 py-1 text-right text-[12px] outline-none focus:border-accent ${over ? 'border-red/60 text-red' : 'border-border text-ink'}`}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {error && <p className="mt-3 text-xs text-red">{error}</p>}
      {accountId != null && lines.length > 0 && (
        <div className="mt-4 flex items-center justify-end gap-2">
          <button type="button" onClick={close} className="rounded-lg border border-border px-3 py-1.5 text-[12px] text-muted hover:text-ink">
            Cancel
          </button>
          <button type="button" disabled={busy || changes.length === 0} onClick={() => void save()} className="rounded-lg btn-primary px-4 py-1.5 text-[12px] disabled:opacity-50">
            {busy ? 'Saving…' : changes.length > 0 ? `Save ${changes.length} change${changes.length === 1 ? '' : 's'}` : 'Save'}
          </button>
        </div>
      )}
    </Modal>
  );
}
