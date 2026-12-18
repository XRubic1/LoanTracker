import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WebLogin, WebLookup } from '@/lib/brokerWeb';
import { listWebLogins, loadWebLookups, requestWebLookup } from '@/lib/brokerWebApi';
import { invoiceKeyOf } from '@/lib/invoiceKey';

interface Inv {
  invoice_key: number;
  customer: string;
  invoice_no: string;
  amount: number;
  po?: string;
}

const POLL_MS = 5000;
/** How many lookups are asked for at once; the worker takes them one after another. */
const AT_ONCE = 4;

/**
 * Brokers of the batch that have a website login get their loads looked up on the website as soon as the batch is open,
 * with no clicks. Results come back by polling while any is waiting. Nothing here ever blocks the review: failures stay quiet.
 */
export function useBatchWebLookups(rows: Inv[], /** Load numbers the system gave (by invoice key), for invoices whose own list entry has none. */ found: Record<number, string> = {}) {
  const foundKey = JSON.stringify(found);
  const invoices = useMemo(() => rows.map((i) => ({ ...i, po: i.po?.trim() || (JSON.parse(foundKey) as Record<number, string>)[i.invoice_key] || '' })), [rows, foundKey]);
  const [logins, setLogins] = useState<WebLogin[]>([]);
  const [lookups, setLookups] = useState<Map<string, WebLookup>>(new Map());
  const asked = useRef(new Set<string>());
  const mine = useMemo(() => {
    const keys = new Set(logins.map((l) => l.brokerKey));
    return invoices.filter((i) => i.po?.trim() && keys.has(invoiceKeyOf(i.customer)));
  }, [invoices, logins]);
  const items = useMemo(() => mine.map((i) => ({ brokerKey: invoiceKeyOf(i.customer), loadNumber: i.po!.trim() })), [mine]);
  const itemsKey = JSON.stringify(items);

  useEffect(() => {
    let live = true;
    listWebLogins().then((l) => live && setLogins(l), () => {});
    return () => {
      live = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const wanted = JSON.parse(itemsKey) as { brokerKey: string; loadNumber: string }[];
    if (!wanted.length) return [];
    const rows = await loadWebLookups(wanted).catch(() => null);
    if (rows) setLookups(new Map(rows.map((r) => [`${r.brokerKey}|${r.loadNumber}`, r])));
    return rows ?? [];
  }, [itemsKey]);

  // Ask for the loads that have no answer yet, a few at a time, then read what is there.
  useEffect(() => {
    let live = true;
    void (async () => {
      const have = await refresh();
      const known = new Set(have.map((r) => `${r.brokerKey}|${r.loadNumber}`));
      const todo = mine.filter((i) => {
        const k = `${invoiceKeyOf(i.customer)}|${i.po!.trim()}`;
        return !known.has(k) && !asked.current.has(k);
      });
      for (let n = 0; n < todo.length && live; n += AT_ONCE) {
        await Promise.all(
          todo.slice(n, n + AT_ONCE).map((i) => {
            asked.current.add(`${invoiceKeyOf(i.customer)}|${i.po!.trim()}`);
            return requestWebLookup({ brokerKey: invoiceKeyOf(i.customer), brokerName: i.customer, loadNumber: i.po!.trim(), invoiceNo: i.invoice_no, billed: i.amount }).catch(() => null);
          })
        );
      }
      if (live && todo.length) await refresh();
    })();
    return () => {
      live = false;
    };
  }, [mine, refresh]);

  const waiting = [...lookups.values()].some((l) => l.status === 'queued' || l.status === 'running');
  useEffect(() => {
    if (!waiting) return;
    const t = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(t);
  }, [waiting, refresh]);

  const loadOf = (inv: Inv) => inv.po?.trim() || found[inv.invoice_key] || '';
  const again = useCallback(
    async (inv: Inv) => {
      const load = inv.po?.trim() || (JSON.parse(foundKey) as Record<number, string>)[inv.invoice_key];
      if (!load) return;
      await requestWebLookup({ brokerKey: invoiceKeyOf(inv.customer), brokerName: inv.customer, loadNumber: load, invoiceNo: inv.invoice_no, billed: inv.amount, again: true });
      await refresh();
    },
    [refresh, foundKey]
  );

  return { hasLogin: (customer: string) => logins.some((l) => l.brokerKey === invoiceKeyOf(customer)), loadOf, lookupFor: (inv: Inv) => (loadOf(inv) ? lookups.get(`${invoiceKeyOf(inv.customer)}|${loadOf(inv)}`) : undefined), again };
}
