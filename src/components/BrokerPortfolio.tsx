/** The broker portfolio inside the broker panel: the two credit limits, the limit per client with its warnings, and the managed contacts. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { isOver, limitWarnings, normalizeContacts, parseLimit, type BrokerContact, type ClientBalance } from '@/lib/brokerPortfolio';
import { loadClientExposure, loadPortfolio, removeClientLimit, removeContact, saveClientLimit, saveContact, saveMainContact, saveOwnLimit, setCc, setMainContact, type Portfolio } from '@/lib/brokerPortfolioDb';

const FAINT = 'border-[rgba(128,128,128,0.16)]';
const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');
const inputCls = 'rounded-lg border border-border bg-surface px-2 py-1 text-[12px] text-ink outline-none focus:border-accent';
const linkBtn = 'text-[11px] text-muted hover:text-ink';

/** Tells the app-wide banner that a limit changed, so it reads them again. */
export const LIMITS_CHANGED = 'broker-limits-changed';
const changed = () => window.dispatchEvent(new Event(LIMITS_CHANGED));

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={`border-t ${FAINT} py-3`}>
      <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-widest text-label">{title}</h3>
      {children}
    </section>
  );
}

type Draft = { id: number | null; main: boolean; name: string; email: string; phone: string; title: string; isCc: boolean };
const blank: Draft = { id: null, main: false, name: '', email: '', phone: '', title: '', isCc: false };

export function BrokerPortfolio({ brokerKey, brokerName, cadenceLimit, ownBalance }: { brokerKey: string; brokerName: string; cadenceLimit: number | null; /** Open balance over all clients; null while it is read. */ ownBalance: number | null }) {
  const [data, setData] = useState<Portfolio | null>(null);
  const [exposure, setExposure] = useState<ClientBalance[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ownText, setOwnText] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pick, setPick] = useState('');
  const [limitText, setLimitText] = useState('');

  const reload = useCallback(async () => {
    const p = await loadPortfolio(brokerKey);
    setData(p);
    setOwnText(p.ownLimit == null ? '' : String(p.ownLimit));
  }, [brokerKey]);

  useEffect(() => {
    let live = true;
    reload().catch((e) => live && setError(errText(e)));
    loadClientExposure([brokerKey]).then(
      (rows) => live && setExposure(rows.map((r) => ({ accountId: r.accountId, client: r.client, balance: r.balance }))),
      () => live && setExposure([])
    );
    return () => {
      live = false;
    };
  }, [brokerKey, reload]);

  /** Runs a change, reads the portfolio again and tells the banner. */
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
      changed();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const contacts = useMemo(() => normalizeContacts(data?.contacts ?? []), [data]);
  const warnings = useMemo(
    () => (data ? limitWarnings({ brokerKey, brokerName, ownLimit: data.ownLimit, ownBalance, clientLimits: data.clientLimits, balances: exposure ?? [] }) : []),
    [data, exposure, ownBalance, brokerKey, brokerName]
  );
  const owed = new Map((exposure ?? []).map((b) => [b.accountId, b]));
  const unlimited = (exposure ?? []).filter((b) => !data?.clientLimits.some((l) => l.accountId === b.accountId));

  if (error && !data) return <Block title="Portfolio"><p className="text-[12px] text-yellow">{error}</p></Block>;
  if (!data) return <Block title="Portfolio"><span className="text-[12px] text-muted">Reading…</span></Block>;

  const saveOwn = () => {
    const v = parseLimit(ownText);
    if (v === undefined) return setError('Type the limit as a plain amount, for example 25000.');
    void run(() => saveOwnLimit(brokerKey, brokerName, v));
  };
  const addClientLimit = () => {
    const account = (exposure ?? []).find((b) => String(b.accountId) === pick);
    const v = parseLimit(limitText);
    if (!account || v == null || v === undefined) return setError('Pick a client and type its limit as a plain amount.');
    void run(async () => {
      await saveClientLimit(brokerKey, brokerName, account.accountId, account.client, v);
      setPick('');
      setLimitText('');
    });
  };
  const submitDraft = () => {
    if (!draft) return;
    void run(async () => {
      if (draft.main && draft.id != null) await saveMainContact(draft.id, draft);
      else await saveContact(brokerKey, draft.id, draft);
      setDraft(null);
    });
  };
  const edit = (c: BrokerContact) => setDraft({ id: c.id, main: c.isMain, name: c.name, email: c.email, phone: c.phone, title: c.title, isCc: c.isCc });

  return (
    <>
      <Block title="Credit limits">
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-surface px-2 py-1.5 text-center">
            <div className="text-[10px] text-muted">Cadence limit</div>
            <div className="text-base font-semibold tabular-nums text-ink">{cadenceLimit ? usd(cadenceLimit) : '–'}</div>
            <div className="text-[10px] text-muted">read only</div>
          </div>
          <div className="rounded-lg bg-surface px-2 py-1.5 text-center">
            <div className="text-[10px] text-muted">Your limit</div>
            <div className="text-base font-semibold tabular-nums text-ink">{data.ownLimit != null ? usd(data.ownLimit) : '–'}</div>
            <div className="text-[10px] text-muted">{ownBalance != null && data.ownLimit ? `${usd(ownBalance)} open` : 'not set'}</div>
          </div>
        </div>
        <div className="mt-2 flex items-center gap-2">
          <input value={ownText} onChange={(e) => setOwnText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveOwn()} placeholder="Your credit limit, $" inputMode="decimal" className={`${inputCls} w-40`} aria-label="Your credit limit" />
          <button type="button" onClick={saveOwn} disabled={busy} className="rounded-lg bg-accent px-3 py-1 text-[12px] font-semibold text-white disabled:opacity-60">Save</button>
          {data.ownLimit != null && <button type="button" onClick={() => { setOwnText(''); void run(() => saveOwnLimit(brokerKey, brokerName, null)); }} disabled={busy} className={linkBtn}>Clear</button>}
        </div>
        {cadenceLimit != null && data.ownLimit != null && data.ownLimit > cadenceLimit && <p className="mt-1 text-[11px] text-yellow">Your limit is above the Cadence limit.</p>}
      </Block>

      {warnings.length > 0 && (
        <div className="mb-1 space-y-1" role="alert">
          {warnings.map((w) => (
            <p key={w.text} className="rounded-lg bg-red/15 px-2 py-1 text-[12px] font-semibold text-red">{w.text}</p>
          ))}
        </div>
      )}

      <Block title="Limit per client">
        {exposure == null ? <span className="text-[12px] text-muted">Reading the balances…</span> : null}
        {data.clientLimits.length === 0 && exposure != null && <p className="mb-2 text-[12px] text-muted">No client limits set. A warning is raised when a client's open balance with this broker goes over its limit.</p>}
        {data.clientLimits.length > 0 && (
          <table className="mb-2 w-full text-[12px] tabular-nums">
            <thead><tr className="text-[10px] uppercase tracking-widest text-label"><th className="py-1 text-left font-medium">Client</th><th className="py-1 text-right font-medium">Open</th><th className="py-1 text-right font-medium">Limit</th><th /></tr></thead>
            <tbody>
              {data.clientLimits.map((l) => {
                const bal = owed.get(l.accountId)?.balance ?? 0;
                const over = isOver(bal, l.limit);
                return (
                  <tr key={l.accountId} className={`border-t ${FAINT}`}>
                    <td className="max-w-[120px] truncate py-1 text-ink" title={l.client}>{l.client}</td>
                    <td className={`py-1 text-right ${over ? 'font-semibold text-red' : 'text-ink'}`}>{exposure == null ? '…' : usd(bal)}</td>
                    <td className="py-1 text-right text-ink">{usd(l.limit)}</td>
                    <td className="py-1 text-right"><button type="button" onClick={() => void run(() => removeClientLimit(brokerKey, l.accountId))} disabled={busy} className={linkBtn}>Remove</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {unlimited.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <select value={pick} onChange={(e) => setPick(e.target.value)} className={`${inputCls} max-w-[11rem]`} aria-label="Client">
              <option value="">Client with open balance…</option>
              {unlimited.map((b) => <option key={b.accountId} value={b.accountId}>{b.client} · {usd(b.balance)}</option>)}
            </select>
            <input value={limitText} onChange={(e) => setLimitText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addClientLimit()} placeholder="Limit, $" inputMode="decimal" className={`${inputCls} w-24`} aria-label="Client limit" />
            <button type="button" onClick={addClientLimit} disabled={busy} className="rounded-lg bg-accent px-3 py-1 text-[12px] font-semibold text-white disabled:opacity-60">Set</button>
          </div>
        ) : exposure != null && <p className="text-[11px] text-muted">Limits can be set for clients that have an open balance with this broker.</p>}
      </Block>

      <Block title="Managed contacts">
        {contacts.length === 0 && !draft && <p className="mb-2 text-[12px] text-muted">No contacts yet.</p>}
        <div className="space-y-1.5">
          {contacts.map((c) => (
            <div key={c.id} className="rounded-lg border border-border px-2 py-1.5 text-[12px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium text-ink">{c.name || c.email}</span>
                {c.isMain && <span className="rounded bg-accent/15 px-1.5 py-px text-[10px] font-semibold text-accent">MAIN</span>}
                {c.isCc && <span className="rounded bg-border px-1.5 py-px text-[10px] font-semibold text-muted">CC</span>}
                {c.title && <span className="text-muted">{c.title}</span>}
              </div>
              <div className="break-all text-muted">{[c.name ? c.email : '', c.phone].filter(Boolean).join(' · ')}</div>
              <div className="mt-0.5 flex flex-wrap gap-3">
                {!c.isMain && <button type="button" onClick={() => void run(() => setMainContact(c.id))} disabled={busy} className={linkBtn}>Make main</button>}
                {!c.isMain && <button type="button" onClick={() => void run(() => setCc(c.id, !c.isCc))} disabled={busy} className={linkBtn}>{c.isCc ? 'Take off CC' : 'Add to CC'}</button>}
                <button type="button" onClick={() => edit(c)} className={linkBtn}>Edit</button>
                <button type="button" onClick={() => void run(() => removeContact(c.id))} disabled={busy} className={linkBtn}>Remove</button>
              </div>
            </div>
          ))}
        </div>
        {draft ? (
          <form onSubmit={(e) => { e.preventDefault(); submitDraft(); }} className="mt-2 grid grid-cols-2 gap-1.5">
            <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Name" className={inputCls} aria-label="Contact name" />
            <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="Role" className={inputCls} aria-label="Contact role" />
            <input value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} placeholder="Email" type="email" className={inputCls} aria-label="Contact email" />
            <input value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} placeholder="Phone" className={inputCls} aria-label="Contact phone" />
            {!draft.main && (
              <label className="col-span-2 flex items-center gap-1.5 text-[12px] text-ink">
                <input type="checkbox" checked={draft.isCc} onChange={(e) => setDraft({ ...draft, isCc: e.target.checked })} /> CC on emails to this broker
              </label>
            )}
            <div className="col-span-2 flex gap-2">
              <button type="submit" disabled={busy} className="rounded-lg bg-accent px-3 py-1 text-[12px] font-semibold text-white disabled:opacity-60">{draft.id == null ? 'Add contact' : 'Save contact'}</button>
              <button type="button" onClick={() => setDraft(null)} className={linkBtn}>Cancel</button>
            </div>
          </form>
        ) : (
          <button type="button" onClick={() => setDraft(blank)} className="mt-2 text-[12px] text-accent hover:underline">+ Add contact</button>
        )}
      </Block>
      {error && <p className="pb-2 text-[12px] text-yellow">{error}</p>}
    </>
  );
}
