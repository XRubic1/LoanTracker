import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { hubState, subscribeHub } from '@/lib/brokerHubStore';
import { invoiceKeyOf } from '@/lib/invoiceKey';
import { limitWarnings, type LimitWarning } from '@/lib/brokerPortfolio';
import { loadAllLimits, loadClientExposure, type LimitSummary } from '@/lib/brokerPortfolioDb';
import { LIMITS_CHANGED } from '@/components/BrokerPortfolio';

const REFRESH_MS = 15 * 60_000;

/**
 * The broker limits that are over, for the notification banner. Reads the saved limits (two small tables) and, only for brokers
 * that have a client limit, one grouped call for the balances; the broker's own limit is checked against the open balances the
 * Brokers page already loads. Any failure (the SQL not run yet, the function not redeployed) means no warnings, never an error.
 */
export function useBrokerLimitWarnings(enabled: boolean): LimitWarning[] {
  const [limits, setLimits] = useState<LimitSummary | null>(null);
  const [clientWarnings, setClientWarnings] = useState<LimitWarning[]>([]);
  const hub = useSyncExternalStore(subscribeHub, hubState);

  const refresh = useCallback(async () => {
    try {
      const all = await loadAllLimits();
      setLimits(all);
      const keys = [...new Set(all.clientLimits.map((l) => l.brokerKey))];
      const rows = await loadClientExposure(keys);
      setClientWarnings(
        keys.flatMap((k) =>
          limitWarnings({
            brokerKey: k,
            brokerName: all.names[k] || k,
            ownLimit: null,
            ownBalance: null,
            clientLimits: all.clientLimits.filter((l) => l.brokerKey === k),
            balances: rows.filter((r) => r.brokerKey === k),
          })
        )
      );
    } catch {
      setLimits(null);
      setClientWarnings([]);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    const onChange = () => void refresh();
    window.addEventListener(LIMITS_CHANGED, onChange);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(LIMITS_CHANGED, onChange);
    };
  }, [enabled, refresh]);

  if (!enabled || !limits) return [];
  const own = hub.balancesReady
    ? limits.ownLimits.flatMap((o) =>
        limitWarnings({ brokerKey: o.brokerKey, brokerName: o.brokerName, ownLimit: o.limit, ownBalance: hub.balances.get(invoiceKeyOf(o.brokerName))?.balance ?? 0, clientLimits: [], balances: [] })
      )
    : [];
  return [...clientWarnings, ...own];
}
