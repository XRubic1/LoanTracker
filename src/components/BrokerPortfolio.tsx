/**
 * The broker portfolio inside the broker panel, read only: the two credit limits, the limit per client with its warnings, and the
 * contacts. Everything is changed in one edit window (opened by the Edit button in the panel header) and saved together.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { isOver, limitWarnings, normalizeContacts, parseLimit, usage, validateEdit, type BrokerContact, type ClientBalance } from '@/lib/brokerPortfolio';
import { applyPortfolioEdit, loadClientChoices, loadClientExposure, loadPortfolio, type Portfolio } from '@/lib/brokerPortfolioDb';
import { validateClaims } from '@/lib/brokerClaims';

const FAINT = 'border-[rgba(128,128,128,0.16)]';
const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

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

interface ContactRow {
  key: string;
  id: number | null;
  name: string;
  email: string;
  phone: string;
  title: string;
  isCc: boolean;
}
interface ClaimRow {
  key: string;
  id: number | null;
  clientId: number;
  clientName: string;
  amountText: string;
  onHold: boolean;
  resolved: boolean;
  note: string;
  claimDate: string;
}
interface LimitRow {
  accountId: number;
  client: string;
  text: string;
}

/** The edit window: works on a copy, and nothing is saved until Save changes. */
/** A thin bar of how much of a limit is claimed: green, yellow from 80%, red over the limit. */
function UseBar({ balance, limit }: { balance: number; limit: number | null }) {
  const u = usage(balance, limit);
  if (!u) return null;
  const tone = u.over ? 'bg-red' : u.pct >= 80 ? 'bg-yellow' : 'bg-green';
  return (
    <div className="flex items-center gap-2" title={`${usd(balance)} of ${usd(limit!)}`}>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-border"><div className={`h-full ${tone}`} style={{ width: `${u.bar}%` }} /></div>
      <span className={`w-10 text-right text-[11px] tabular-nums ${u.over ? 'font-semibold text-red' : 'text-muted'}`}>{u.pct}%</span>
    </div>
  );
}

function EditWindow({ brokerKey, brokerName, cadenceLimit, ownBalance, data, exposure, overview, onFile, onClose, onSaved }: { overview: React.ReactNode; onFile: { emails: string[]; phones: string[] }; brokerKey: string; brokerName: string; cadenceLimit: number | null; ownBalance: number | null; data: Portfolio; exposure: ClientBalance[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [ownText, setOwnText] = useState(data.ownLimit == null ? '' : String(data.ownLimit));
  const [limits, setLimits] = useState<LimitRow[]>(data.clientLimits.map((l) => ({ accountId: l.accountId, client: l.client, text: String(l.limit) })));
  const [contacts, setContacts] = useState<ContactRow[]>(
    normalizeContacts(data.contacts).map((c) => ({ key: `c${c.id}`, id: c.id, name: c.name, email: c.email, phone: c.phone, title: c.title, isCc: c.isCc }))
  );
  const [mainKey, setMainKey] = useState<string | null>(() => {
    const m = data.contacts.find((c) => c.isMain);
    return m ? `c${m.id}` : null;
  });
  const [claims, setClaims] = useState<ClaimRow[]>(
    data.claims.map((c) => ({ key: `k${c.id}`, id: c.id, clientId: c.clientId, clientName: c.clientName, amountText: c.amount == null ? '' : String(c.amount), onHold: c.accountOnHold, resolved: c.resolved, note: c.note, claimDate: c.claimDate }))
  );
  const [clientChoices, setClientChoices] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => {
    loadClientChoices().then(setClientChoices, () => undefined);
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [next, setNext] = useState(1);
  const setClaim = (key: string, patch: Partial<ClaimRow>) => setClaims((cs) => cs.map((c) => (c.key === key ? { ...c, ...patch } : c)));

  /** What is on file and not yet a contact. Adding one never makes it main unless that is chosen. */
  const taken = new Set(contacts.flatMap((c) => [c.email.trim().toLowerCase(), c.phone.replace(/\D/g, '')]).filter(Boolean));
  const suggestions = [...onFile.emails.map((v) => ({ kind: 'email' as const, value: v })), ...onFile.phones.map((v) => ({ kind: 'phone' as const, value: v }))].filter((s) => !taken.has(s.kind === 'email' ? s.value.trim().toLowerCase() : s.value.replace(/\D/g, '')));
  const addFromFile = (s: { kind: 'email' | 'phone'; value: string }, main: boolean) => {
    const key = `n${next}`;
    setNext(next + 1);
    setContacts((cs) => [...cs, { key, id: null, name: s.kind === 'phone' ? s.value : '', title: '', email: s.kind === 'email' ? s.value : '', phone: s.kind === 'phone' ? s.value : '', isCc: false }]);
    if (main) setMainKey(key);
  };
  const unused = exposure.filter((b) => !limits.some((l) => l.accountId === b.accountId));
  const setContact = (key: string, patch: Partial<ContactRow>) => setContacts((cs) => cs.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  const owed = new Map(exposure.map((b) => [b.accountId, b.balance]));

  const save = async () => {
    const problem = validateEdit({ ownText, clientTexts: limits.map((l) => ({ client: l.client, text: l.text })), contacts }) ?? validateClaims(claims.map((c) => ({ clientId: c.clientId, clientName: c.clientName, amountText: c.amountText })));
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      await applyPortfolioEdit(brokerKey, brokerName, data, {
        ownLimit: parseLimit(ownText) ?? null,
        clientLimits: limits.map((l) => ({ accountId: l.accountId, client: l.client, limit: parseLimit(l.text) as number })),
        contacts: contacts.map((c) => ({ id: c.id, name: c.name, email: c.email, phone: c.phone, title: c.title, isCc: c.isCc, isMain: c.key === mainKey })),
        claims: claims.map((c) => ({ id: c.id, brokerKey, brokerName, clientId: c.clientId, clientName: c.clientName, amount: parseLimit(c.amountText) ?? null, accountOnHold: c.onHold, resolved: c.resolved, note: c.note, claimDate: c.claimDate })),
      });
      await onSaved();
      onClose();
    } catch (e) {
      setError(errText(e));
      // Part of it may have been saved; the page shows what is stored now.
      await onSaved().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const field = 'w-full rounded-lg border border-border bg-surface px-2 py-1 text-[12px] text-ink outline-none focus:border-accent';
  const head = 'mb-1.5 text-[11px] font-semibold uppercase tracking-widest text-label';
  const x = 'flex-shrink-0 px-1 text-[13px] leading-none text-muted hover:text-red';
  return (
    <Modal open onClose={busy ? () => undefined : onClose} title={`Edit ${brokerName}`} subtitle="Everything about this broker, with what you can change on the right" panelClassName="panel-surface rounded-2xl p-5 w-full h-full max-w-none max-h-none overflow-y-auto scrollable">
      <div className="grid gap-8 text-[12px] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <aside className="min-w-0">{overview}</aside>
        <div className="min-w-0">
        <section className="pb-3">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={head} htmlFor="cadence-limit">Cadence limit</label>
              <input id="cadence-limit" value={cadenceLimit ? usd(cadenceLimit) : '–'} disabled readOnly className={`${field} cursor-not-allowed bg-border/40 text-muted`} />
            </div>
            <div>
              <label className={head} htmlFor="own-limit">Your limit</label>
              <input id="own-limit" value={ownText} onChange={(e) => setOwnText(e.target.value)} inputMode="decimal" placeholder="$" className={field} />
            </div>
          </div>
          {ownBalance != null && <div className="mt-1.5"><UseBar balance={ownBalance} limit={parseLimit(ownText) ?? null} /></div>}
        </section>

        <section className={`border-t ${FAINT} py-3`}>
          <h4 className={head}>Limit per client</h4>
          <div className="space-y-1.5">
            {limits.map((l) => (
              <div key={l.accountId}>
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-ink" title={l.client}>{l.client}</span>
                <span className="w-16 flex-shrink-0 text-right tabular-nums text-muted">{usd(owed.get(l.accountId) ?? 0)}</span>
                <input value={l.text} onChange={(e) => setLimits((ls) => ls.map((y) => (y.accountId === l.accountId ? { ...y, text: e.target.value } : y)))} inputMode="decimal" aria-label={`Limit for ${l.client}`} placeholder="$" className={`${field} w-24`} />
                <button type="button" onClick={() => setLimits((ls) => ls.filter((y) => y.accountId !== l.accountId))} className={x} aria-label={`Remove ${l.client}`}>×</button>
              </div>
              {owed.has(l.accountId) || parseLimit(l.text) ? <UseBar balance={owed.get(l.accountId) ?? 0} limit={parseLimit(l.text) ?? null} /> : null}
              </div>
            ))}
          </div>
          {unused.length > 0 && (
            <select
              value=""
              onChange={(e) => {
                const b = unused.find((y) => String(y.accountId) === e.target.value);
                if (b) setLimits((ls) => [...ls, { accountId: b.accountId, client: b.client, text: '' }]);
              }}
              className={`${field} mt-1.5 w-auto max-w-full text-accent`}
              aria-label="Add client"
            >
              <option value="">+ Add client</option>
              {unused.map((b) => <option key={b.accountId} value={b.accountId}>{b.client} · {usd(b.balance)}</option>)}
            </select>
          )}
        </section>

        <section className={`border-t ${FAINT} py-3`}>
          <h4 className={head}>Claims</h4>
          <div className="space-y-1.5">
            {claims.map((c) => (
              <div key={c.key} className="rounded-lg border border-border p-1.5">
                <div className="grid grid-cols-[1fr_7rem] gap-1.5">
                  {c.id == null ? (
                    <select value={c.clientId || ''} onChange={(e) => { const ch = clientChoices.find((x) => x.id === Number(e.target.value)); setClaim(c.key, { clientId: ch?.id ?? 0, clientName: ch?.name ?? '' }); }} className={field} aria-label="Client">
                      <option value="">Client…</option>
                      {clientChoices.map((ch) => <option key={ch.id} value={ch.id}>{ch.name}</option>)}
                    </select>
                  ) : (
                    <span className="truncate px-1 py-1 font-medium text-ink" title={c.clientName}>{c.clientName}</span>
                  )}
                  <input value={c.amountText} onChange={(e) => setClaim(c.key, { amountText: e.target.value })} inputMode="decimal" placeholder="Claim $" aria-label="Claim amount" className={field} />
                </div>
                <input value={c.note} onChange={(e) => setClaim(c.key, { note: e.target.value })} placeholder="Note" aria-label="Claim note" maxLength={1000} className={`${field} mt-1.5`} />
                <div className="mt-1 flex items-center gap-3 text-ink">
                  <label className="flex items-center gap-1"><input type="checkbox" checked={c.onHold} onChange={(e) => setClaim(c.key, { onHold: e.target.checked })} /> Whole account on hold</label>
                  <label className="flex items-center gap-1"><input type="checkbox" checked={c.resolved} onChange={(e) => setClaim(c.key, { resolved: e.target.checked })} /> Resolved</label>
                  <button type="button" onClick={() => setClaims((cs) => cs.filter((y) => y.key !== c.key))} className={`${x} ml-auto`} aria-label="Remove claim">×</button>
                </div>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => { const key = `m${next}`; setNext(next + 1); setClaims((cs) => [...cs, { key, id: null, clientId: 0, clientName: '', amountText: '', onHold: false, resolved: false, note: '', claimDate: new Date().toISOString().slice(0, 10) }]); }} className="mt-1.5 text-accent hover:underline">+ Add claim</button>
        </section>

        <section className={`border-t ${FAINT} py-3`}>
          <h4 className={head}>Contacts</h4>
          <div className="space-y-1.5">
            {contacts.map((c) => (
              <div key={c.key} className="rounded-lg border border-border p-1.5">
                <div className="grid grid-cols-2 gap-1.5">
                  <input value={c.name} onChange={(e) => setContact(c.key, { name: e.target.value })} placeholder="Name" aria-label="Name" className={field} />
                  <input value={c.title} onChange={(e) => setContact(c.key, { title: e.target.value })} placeholder="Role" aria-label="Role" className={field} />
                  <input value={c.email} onChange={(e) => setContact(c.key, { email: e.target.value })} placeholder="Email" aria-label="Email" type="email" className={field} />
                  <input value={c.phone} onChange={(e) => setContact(c.key, { phone: e.target.value })} placeholder="Phone" aria-label="Phone" className={field} />
                </div>
                <div className="mt-1 flex items-center gap-3 text-ink">
                  <label className="flex items-center gap-1"><input type="radio" name="main-contact" checked={mainKey === c.key} onChange={() => { setMainKey(c.key); setContact(c.key, { isCc: false }); }} /> Main</label>
                  <label className="flex items-center gap-1"><input type="checkbox" checked={c.isCc && mainKey !== c.key} disabled={mainKey === c.key} onChange={(e) => setContact(c.key, { isCc: e.target.checked })} /> CC</label>
                  <button type="button" onClick={() => { setContacts((cs) => cs.filter((y) => y.key !== c.key)); if (mainKey === c.key) setMainKey(null); }} className={`${x} ml-auto`} aria-label="Remove contact">×</button>
                </div>
              </div>
            ))}
          </div>
          {suggestions.length > 0 && (
            <div className="mt-2 space-y-1">
              <div className="text-[11px] uppercase tracking-widest text-label">On file</div>
              {suggestions.map((s) => (
                <div key={s.value} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-ink" title={s.value}>{s.value}</span>
                  <button type="button" onClick={() => addFromFile(s, false)} className="text-accent hover:underline">+ Add</button>
                  <button type="button" onClick={() => addFromFile(s, true)} className="text-accent hover:underline">+ Add as main</button>
                </div>
              ))}
            </div>
          )}
          <button type="button" onClick={() => { const key = `n${next}`; setNext(next + 1); setContacts((cs) => [...cs, { key, id: null, name: '', email: '', phone: '', title: '', isCc: false }]); }} className="mt-1.5 text-accent hover:underline">+ Add contact</button>
        </section>

        {error && <p className="pb-2 text-red" role="alert">{error}</p>}
        <div className={`sticky bottom-0 -mb-1 flex justify-end gap-2 border-t ${FAINT} bg-panel py-3`}>
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg border border-border px-3 py-1 text-ink disabled:opacity-60">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={busy} className="rounded-lg bg-accent px-3 py-1 font-semibold text-white disabled:opacity-60">{busy ? 'Saving…' : 'Save changes'}</button>
        </div>
        </div>
      </div>
    </Modal>
  );
}

export function BrokerPortfolio({ brokerKey, brokerName, cadenceLimit, ownBalance, editOpen, onEditClose, overview = null, onFile = { emails: [], phones: [] } }: { /** What the panel shows about the broker, repeated read only on the left of the edit window. */ overview?: React.ReactNode; /** Emails and phones already on file (FactorSoft and the portal): offered as contacts, never made main by themselves. */ onFile?: { emails: string[]; phones: string[] }; brokerKey: string; brokerName: string; cadenceLimit: number | null; /** Open balance over all clients; null while it is read. */ ownBalance: number | null; /** The edit window is open (the Edit button is in the panel header). */ editOpen: boolean; onEditClose: () => void }) {
  const [data, setData] = useState<Portfolio | null>(null);
  const [exposure, setExposure] = useState<ClientBalance[] | null>(null);
  /** What each client has open is read from every client of every team: only when asked for. */
  const [wantExposure, setWantExposure] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setData(await loadPortfolio(brokerKey));
    changed();
  }, [brokerKey]);

  useEffect(() => {
    let live = true;
    loadPortfolio(brokerKey).then((p) => live && setData(p), (e) => live && setError(errText(e)));
    return () => {
      live = false;
    };
  }, [brokerKey]);
  useEffect(() => {
    if (!wantExposure) return;
    let live = true;
    loadClientExposure([brokerKey]).then(
      (rows) => live && setExposure(rows.map((r) => ({ accountId: r.accountId, client: r.client, balance: r.balance }))),
      () => live && setExposure([])
    );
    return () => {
      live = false;
    };
  }, [brokerKey, wantExposure]);

  const contacts = useMemo(() => normalizeContacts(data?.contacts ?? []), [data]);
  const warnings = useMemo(
    () => (data ? limitWarnings({ brokerKey, brokerName, ownLimit: data.ownLimit, ownBalance, clientLimits: data.clientLimits, balances: exposure ?? [] }) : []),
    [data, exposure, ownBalance, brokerKey, brokerName]
  );
  const owed = new Map((exposure ?? []).map((b) => [b.accountId, b.balance]));

  if (error && !data) return <Block title="Portfolio"><p className="text-[12px] text-yellow">{error}</p></Block>;
  if (!data) return <Block title="Portfolio"><span className="text-[12px] text-muted">Reading…</span></Block>;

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
        {exposure == null && !wantExposure && data.clientLimits.length > 0 && (
          <button type="button" onClick={() => setWantExposure(true)} className="mb-1 text-[12px] text-accent hover:underline">Show what each client has open</button>
        )}
        {data.clientLimits.length === 0 ? (
          <p className="text-[12px] text-muted">No client limits set.</p>
        ) : (
          <table className="w-full text-[12px] tabular-nums">
            <thead><tr className="text-[10px] uppercase tracking-widest text-label"><th className="py-1 text-left font-medium">Client</th><th className="py-1 text-right font-medium">Open</th><th className="py-1 text-right font-medium">Limit</th></tr></thead>
            <tbody>
              {data.clientLimits.map((l) => {
                const bal = owed.get(l.accountId) ?? 0;
                return (
                  <tr key={l.accountId} className={`border-t ${FAINT}`}>
                    <td className="max-w-[140px] truncate py-1 text-ink" title={l.client}>{l.client}</td>
                    <td className={`py-1 text-right ${isOver(bal, l.limit) ? 'font-semibold text-red' : 'text-ink'}`}>{exposure == null ? (wantExposure ? '…' : '–') : usd(bal)}</td>
                    <td className="py-1 text-right text-ink">{usd(l.limit)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Block>

      <Block title="Claims">
        {data.claims.length === 0 ? (
          <p className="text-[12px] text-muted">No claims.</p>
        ) : (
          <div className="space-y-1.5">
            {data.claims.map((c) => (
              <div key={c.id} className={`rounded-lg border px-2 py-1.5 text-[12px] ${c.resolved ? 'border-border text-muted' : 'border-red/30'}`}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-ink">{c.clientName}</span>
                  {c.amount != null && <span className={`tabular-nums ${c.resolved ? '' : 'font-semibold text-red'}`}>{usd(c.amount)}</span>}
                  {c.accountOnHold && !c.resolved && <span className="rounded bg-red/15 px-1.5 py-px text-[10px] font-semibold text-red">ACCOUNT ON HOLD</span>}
                  {c.resolved && <span className="rounded bg-border px-1.5 py-px text-[10px] font-semibold text-muted">RESOLVED</span>}
                  <span className="text-muted">{c.claimDate}</span>
                </div>
                {c.note && <div className="text-muted">{c.note}</div>}
              </div>
            ))}
          </div>
        )}
      </Block>

      <Block title="Managed contacts">
        {contacts.length === 0 ? (
          <p className="text-[12px] text-muted">No contacts yet. Press Edit to add some.</p>
        ) : (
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
              </div>
            ))}
          </div>
        )}
      </Block>

      {editOpen && <EditWindow brokerKey={brokerKey} brokerName={brokerName} cadenceLimit={cadenceLimit} ownBalance={ownBalance} overview={overview} onFile={onFile} data={data} exposure={exposure ?? []} onClose={onEditClose} onSaved={reload} />}
    </>
  );
}

export type { BrokerContact };
