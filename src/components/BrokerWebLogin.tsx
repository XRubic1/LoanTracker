/** A broker's website login, on the Brokers tab: the address, the login and the password (saved encrypted, never shown again). */
import { useEffect, useState } from 'react';
import { validLoadUrl, validLoginUrl, type WebLogin } from '@/lib/brokerWeb';
import { deleteWebLogin, listWebLogins, saveWebLogin } from '@/lib/brokerWebApi';
import { useWebServices, saveWebService } from '@/hooks/useWebServices';
import { dropdownOf, effectiveWeb, storedOf, webTag, WEB_SERVICES } from '@/lib/brokerWebStatus';

const field = 'w-full border border-border bg-surface px-2 py-1 text-[12px] text-ink outline-none focus:border-accent';

/** Whether the broker works on a website (a dropdown, no login needed), and the optional login for looking loads up there. */
export function BrokerWebLogin({ brokerKey, brokerName, auto }: { brokerKey: string; brokerName: string; /** What the FactorSoft notes say. */ auto: string | null }) {
  const marks = useWebServices();
  const stored = marks[brokerKey];
  const now = dropdownOf(stored);
  const [other, setOther] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const shown = effectiveWeb(stored, auto);
  const choose = async (choice: string, name: string) => {
    const made = storedOf(choice, name);
    if ('error' in made) return setStatusMessage(made.error);
    setStatusMessage('');
    try {
      await saveWebService(brokerKey, brokerName, made.value);
    } catch (e) {
      setStatusMessage(e instanceof Error ? e.message : 'Could not save');
    }
  };
  const [saved, setSaved] = useState<WebLogin | null | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState('');
  const [loadUrl, setLoadUrl] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let live = true;
    setSaved(undefined);
    setEditing(false);
    listWebLogins().then(
      (all) => live && setSaved(all.find((l) => l.brokerKey === brokerKey) ?? null),
      (e) => live && (setSaved(null), setMessage(e instanceof Error ? e.message : 'Could not read the saved login'))
    );
    return () => {
      live = false;
    };
  }, [brokerKey]);

  const open = () => {
    setUrl(saved?.url ?? '');
    setLoadUrl(saved?.loadUrl ?? '');
    setUsername(saved?.username ?? '');
    setPassword('');
    setMessage('');
    setEditing(true);
  };
  const save = async () => {
    if (!validLoginUrl(url)) return setMessage('The website address must start with https://');
    if (validLoadUrl(loadUrl, url) === undefined) return setMessage('The load page address must be on the same website and contain {load} where the load number goes.');
    setBusy(true);
    try {
      await saveWebLogin({ brokerKey, brokerName, url: url.trim(), loadUrl: loadUrl.trim(), username: username.trim(), password });
      setSaved({ brokerKey, brokerName, url: validLoginUrl(url)!, loadUrl: loadUrl.trim(), username: username.trim() });
      setEditing(false);
      setPassword('');
      setMessage('');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(`Remove the website login for ${brokerName}?`)) return;
    setBusy(true);
    try {
      await deleteWebLogin(brokerKey);
      setSaved(null);
      setEditing(false);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Could not remove');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mb-3 rounded-lg border border-border p-2.5">
      <div className="mb-1.5 space-y-1">
        <div className="flex items-center gap-2">
          <h4 className="flex-1 text-[10px] font-medium uppercase tracking-widest text-label">On the web?</h4>
          {shown && <span className="rounded-full border border-accent/50 bg-accent/10 px-2 text-[10px] font-semibold text-accent">{webTag(shown)}</span>}
        </div>
        <select aria-label="Is this broker on a website?" value={now.choice} onChange={(e) => void choose(e.target.value, other)} className={field}>
          <option value="">{auto ? `Auto: ${webTag(auto)} (from the FactorSoft notes)` : 'Auto: not on the web (from the FactorSoft notes)'}</option>
          <option value="none">Not on the web</option>
          <option value="web">Web</option>
          {WEB_SERVICES.map((s) => <option key={s} value={s}>{webTag(s)}</option>)}
          <option value="other">Other service…</option>
        </select>
        {now.choice === 'other' && (
          <input defaultValue={now.other} onChange={(e) => setOther(e.target.value)} onBlur={(e) => void choose('other', e.target.value)} placeholder="Name of the service, then click away" aria-label="Service name" className={field} />
        )}
        {statusMessage && <p className="text-[11px] text-red" role="alert">{statusMessage}</p>}
      </div>
      <div className="mb-1 flex items-center gap-2 border-t border-border pt-1.5">
        <h4 className="flex-1 text-[10px] font-medium uppercase tracking-widest text-label">Website login (optional)</h4>
        {!editing && saved !== undefined && <button type="button" onClick={open} className="text-[11px] text-accent hover:underline">{saved ? 'Edit' : 'Add'}</button>}
      </div>
      {saved === undefined && <span className="text-[12px] text-muted">Reading…</span>}
      {saved && !editing && (
        <div className="space-y-0.5 text-[12px]">
          <div className="break-all text-ink">{saved.url}</div>
          <div className="break-all text-muted">{saved.username} · password saved</div>
          {saved.loadUrl && <div className="break-all text-muted">Load page: {saved.loadUrl}</div>}
          <p className="text-[11px] text-muted">Loads of this broker are looked up on the website while you work a batch.</p>
        </div>
      )}
      {saved === null && !editing && <p className="text-[12px] text-muted">No login saved. Add one and the app looks up this broker's loads on its website for you. You don't need it just to mark the broker as on the web.</p>}
      {editing && (
        <form className="space-y-1.5" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://app.traffix.com" aria-label="Website address" className={field} />
          <input value={loadUrl} onChange={(e) => setLoadUrl(e.target.value)} placeholder="Load page (optional): https://app.traffix.com/CPA/shipmentDetails/{load}" aria-label="Load page address" className={field} />
          <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Login email" aria-label="Login email" autoComplete="off" className={field} />
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={saved ? 'Password (empty keeps the saved one)' : 'Password'} aria-label="Password" autoComplete="new-password" className={field} />
          <div className="flex items-center gap-2">
            <button type="submit" disabled={busy} className="border border-accent bg-accent px-2.5 py-1 text-[12px] font-semibold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
            <button type="button" onClick={() => setEditing(false)} className="px-2 py-1 text-[12px] text-muted hover:text-ink">Cancel</button>
            {saved && <button type="button" onClick={() => void remove()} disabled={busy} className="ml-auto px-2 py-1 text-[12px] text-red hover:underline">Remove</button>}
          </div>
          <p className="text-[10px] text-muted">The password is saved encrypted and is never shown again. The AI never sees it.</p>
        </form>
      )}
      {message && <p className="mt-1 text-[11px] text-red" role="alert">{message}</p>}
    </section>
  );
}
