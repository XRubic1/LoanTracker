import { useEffect, useMemo, useState } from 'react';
import { useOpenClaims } from '@/hooks/useOpenClaims';
import { claimsAgainst, type BrokerStanding } from '@/lib/batchLimits';
import { loadAllLimits, loadClientExposure, type LimitSummary } from '@/lib/brokerPortfolioDb';
import { invoiceKeyOf } from '@/lib/invoiceKey';

/** For each broker of the batch: the client's open claims with it, its limits, and what is open now, so the batch can be judged as it is worked. */
export function useBatchStanding(accountId: number, clientId: number | null | undefined, invoices: { customer: string; amount: number }[]): Record<string, BrokerStanding> {
  const all = useOpenClaims();
  const keys = useMemo(() => [...new Set(invoices.map((i) => invoiceKeyOf(i.customer)).filter(Boolean))].sort(), [invoices]);
  const keyText = keys.join('|');
  const [limits, setLimits] = useState<LimitSummary | null>(null);
  const [open, setOpen] = useState<{ brokerKey: string; accountId: number; balance: number }[]>([]);
  useEffect(() => {
    let live = true;
    // Failures leave the banner out: it is a warning on top of the review, never a reason to stop it.
    loadAllLimits().then((l) => live && setLimits(l), () => {});
    loadClientExposure(keyText ? keyText.split('|') : []).then((r) => live && setOpen(r), () => {});
    return () => {
      live = false;
    };
  }, [keyText]);
  return useMemo(() => {
    const out: Record<string, BrokerStanding> = {};
    for (const key of keys) {
      const mine = open.filter((o) => o.brokerKey === key);
      out[key] = {
        claims: claimsAgainst(all, clientId, key),
        clientLimit: limits?.clientLimits.find((l) => l.brokerKey === key && l.accountId === accountId)?.limit ?? null,
        clientOpen: mine.filter((o) => o.accountId === accountId).reduce((n, o) => n + o.balance, 0),
        ownLimit: limits?.ownLimits.find((l) => l.brokerKey === key)?.limit ?? null,
        ownOpen: mine.reduce((n, o) => n + o.balance, 0),
        batch: invoices.filter((i) => invoiceKeyOf(i.customer) === key).reduce((n, i) => n + (Number(i.amount) || 0), 0),
      };
    }
    return out;
  }, [keys, open, limits, all, clientId, accountId, invoices]);
}
