import { useEffect, useState } from 'react';
import type { Client, Reserve } from '@/types';
import {
  getAnalysisOwner,
  listAnalysisAccounts,
  loadReserveLedger,
  loadReserves,
  type AnalysisAccount,
  type ReserveClient,
} from '@/lib/clientAnalysisApi';
import { matchAccount } from '@/lib/clientProfile';
import { accountedFor, coverage, type ReserveLedger } from '@/lib/reserveCoverage';
import { nameKey } from '@/lib/watchList';
import { fmt } from '@/lib/utils';

/** Portal figures are read once and shared by every row, then again after this long. */
const KEEP_MS = 10 * 60 * 1000;
/** Reserve histories are read live from the portal, so only a few at a time. */
const PARALLEL = 3;

const cache = new Map<string, { at: number; value: Promise<unknown> }>();
function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.value as Promise<T>;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  return value;
}

let running = 0;
const waiting: (() => void)[] = [];
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (running >= PARALLEL) await new Promise<void>((go) => waiting.push(go));
  else running += 1;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

type Portal =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'no-login' }
  | { state: 'ready'; snapshot: ReserveClient['snapshot']; ledger: ReserveLedger | null; history: 'loading' | 'done' | string };

const message = (err: unknown) => (err instanceof Error ? err.message : 'Could not read the portal.');

function usePortalReserve(name: string, since: string | null, client: Client | null, team: string): Portal {
  const [portal, setPortal] = useState<Portal>({ state: 'loading' });
  const clientId = client?.id ?? null;

  useEffect(() => {
    if (!since) return;
    let live = true;
    const set = (next: Portal) => live && setPortal(next);
    const who = `${getAnalysisOwner() ?? ''}|${team}`;
    set({ state: 'loading' });
    (async () => {
      const [accounts, reserves] = await Promise.all([
        cached<AnalysisAccount[]>(`accounts|${who}`, () => listAnalysisAccounts().then((r) => r.accounts)),
        cached<ReserveClient[]>(`reserves|${who}`, loadReserves),
      ]);
      const account = matchAccount(accounts, client, name);
      if (!account) return set({ state: 'no-login' });
      const snapshot = reserves.find((r) => r.id === account.id)?.snapshot ?? null;
      set({ state: 'ready', snapshot, ledger: null, history: 'loading' });
      try {
        const ledger = await cached(`ledger|${who}|${account.id}|${since}`, () => inTurn(() => loadReserveLedger(account.id, since)));
        set({ state: 'ready', snapshot, ledger, history: 'done' });
      } catch (err) {
        set({ state: 'ready', snapshot, ledger: null, history: message(err) });
      }
    })().catch((err) => set({ state: 'error', message: message(err) }));
    return () => {
      live = false;
    };
    // The client record only matters through its id and name.
  }, [name, since, clientId, team]);

  return portal;
}

/** 2026-12-10 -> 12/10 */
const short = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}` : '—');

/**
 * Under a reserve that is due: what it was set up for, what has been deducted, how negative the client is now, and how
 * much of that is the old negative against new.
 */
export function ReserveCoverage({ reserve, reserves, clients }: { reserve: Reserve; reserves: Reserve[]; clients?: Client[] }) {
  const [showNew, setShowNew] = useState(false);
  const key = nameKey(reserve.client);
  const accounted = accountedFor(reserves.filter((r) => nameKey(r.client) === key));
  const client = clients?.find((c) => nameKey(c.name) === key) ?? null;
  const portal = usePortalReserve(reserve.client, accounted?.since ?? null, client, reserve.owner_id ?? '');
  if (!accounted) return null;

  const deducted = (reserve.amount * reserve.paidCount) / reserve.installments;
  const ledger = portal.state === 'ready' ? portal.ledger : null;
  const snapshot = portal.state === 'ready' ? portal.snapshot : null;
  const current = ledger ? (ledger.portalReserve ?? ledger.closing) : (snapshot?.cash_reserves ?? null);
  const c = current == null ? null : coverage(accounted.amount, current, ledger);
  const split = c?.split ?? null;
  const older = c && split ? (c.covered == null ? 0 : split.old - c.covered) : 0;
  const since = split?.pieces[0]?.date ?? '';

  return (
    <div className="mt-1 text-[11px] leading-snug tabular-nums" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap items-baseline gap-x-2.5 text-muted">
        <span>
          Set up <b className="font-semibold text-ink">{fmt(reserve.amount)}</b>
        </span>
        <span>
          Deducted <b className="font-semibold text-green">{fmt(deducted)}</b>
        </span>
        {accounted.entries > 1 && (
          <span>
            All {accounted.entries} entries <b className="font-semibold text-ink">{fmt(accounted.amount)}</b>
          </span>
        )}
        {c && current != null && (
          <span>
            Now{' '}
            <b className={`font-semibold ${c.negative > 0 ? 'text-red' : 'text-green'}`}>
              {c.negative > 0 ? `−${fmt(c.negative)}` : `+${fmt(current)}`}
            </b>
            {!ledger && snapshot && <> ({short(snapshot.day)})</>}
          </span>
        )}
      </div>

      {portal.state === 'loading' && <div className="text-muted">Reading the portal…</div>}
      {portal.state === 'error' && <div className="text-muted">{portal.message}</div>}
      {portal.state === 'no-login' && <div className="text-muted">No portal login, so the current reserve is unknown.</div>}
      {portal.state === 'ready' && !c && portal.history !== 'loading' && <div className="text-muted">No recent reserve pull for this client.</div>}

      {c && split && c.negative > 0 && (
        <div className="flex flex-wrap items-baseline gap-x-2.5">
          <span className="rounded bg-amber/10 px-1.5 text-amber">
            Old <b className="font-semibold">{fmt(split.old)}</b>
            {Math.abs(split.startNegative - accounted.amount) > 0.005 && ` of ${fmt(split.startNegative)} on ${short(accounted.since)}`}
          </span>
          {split.added > 0 ? (
            <button type="button" onClick={() => setShowNew((v) => !v)} aria-expanded={showNew} className="rounded bg-red/10 px-1.5 text-red">
              New <b className="font-semibold">{fmt(split.added)}</b>
              {since ? ` since ${short(since)}` : ''} {showNew ? '▴' : '▾'}
            </button>
          ) : (
            <span className="rounded bg-green/10 px-1.5 text-green">Nothing new</span>
          )}
          {older > 0.005 && (
            <span className="rounded bg-red/10 px-1.5 text-red">
              Old above set up <b className="font-semibold">{fmt(older)}</b>
            </span>
          )}
        </div>
      )}
      {showNew && split && (
        <ul className="mt-0.5 border-l-2 border-red/40 pl-2 text-muted">
          {split.pieces.map((p, i) => (
            <li key={i}>
              {short(p.date)} {p.invNo && p.invNo !== '0' ? `INV ${p.invNo}` : p.activity}
              {p.broker ? ` · ${p.broker}` : ''} <span className="font-semibold text-red">{fmt(p.amount)}</span>
            </li>
          ))}
        </ul>
      )}

      {c && !split && c.negative > 0 && (
        <div className={c.difference > 0 ? 'text-red' : 'text-muted'}>
          {c.difference === 0 ? 'Same as set up' : `${fmt(Math.abs(c.difference))} ${c.difference > 0 ? 'more' : 'less'} than set up`}
          <span className="text-muted">
            {portal.state === 'ready' && portal.history === 'loading'
              ? ' · checking old vs new…'
              : c.mismatch
                ? ' · history does not match the portal balance, so old vs new is unknown'
                : ' · old vs new unknown'}
          </span>
        </div>
      )}
      {portal.state === 'ready' && portal.history !== 'loading' && portal.history !== 'done' && (
        <div className="text-muted">
          {/unknown action/i.test(portal.history) ? 'Old vs new needs the client-analysis function deployed.' : portal.history}
        </div>
      )}
    </div>
  );
}
