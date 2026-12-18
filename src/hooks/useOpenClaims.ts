import { useEffect, useSyncExternalStore } from 'react';
import { loadOpenClaims } from '@/lib/brokerPortfolioDb';
import { LIMITS_CHANGED } from '@/components/BrokerPortfolio';
import type { BrokerClaim } from '@/lib/brokerClaims';

/** Open broker claims, read once for the whole app and shared by every worksheet row and form; read again when a portfolio is saved. */
const REFRESH_MS = 10 * 60_000;
let claims: BrokerClaim[] = [];
let readAt = 0;
let reading = false;
const listeners = new Set<() => void>();

async function read(force = false) {
  if (reading || (!force && Date.now() - readAt < REFRESH_MS)) return;
  reading = true;
  try {
    // No table yet (the SQL has not been run) or no access: no claims, never an error on the worksheet.
    claims = (await loadOpenClaims().catch(() => null)) ?? [];
    readAt = Date.now();
    for (const l of listeners) l();
  } finally {
    reading = false;
  }
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function useOpenClaims(): BrokerClaim[] {
  useEffect(() => {
    void read();
    const onChange = () => void read(true);
    window.addEventListener(LIMITS_CHANGED, onChange);
    return () => window.removeEventListener(LIMITS_CHANGED, onChange);
  }, []);
  return useSyncExternalStore(subscribe, () => claims);
}
