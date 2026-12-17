/** Batches page, AI policies: talk to the AI to write the rules, and see every rule the paperwork is checked against. */
import { useCallback, useEffect, useState } from 'react';
import { MicButton } from '@/components/MicButton';
import { ModelPickers } from '@/components/ModelPicker';
import { PolicyBody, PolicyDocument } from '@/components/PolicyDocument';
import { checkItems, parseLine } from '@/lib/policyDoc';
import { applyChange, chatAboutPolicies, holdsInvoice, loadPolicies, type ChatTurn, type Policy, type PolicyChange } from '@/lib/policies';

const field = 'rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const primary = 'rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50';
const small = 'rounded-lg border border-border px-2.5 py-1 text-xs text-ink hover:border-accent';
const why = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong');

export function PoliciesPanel() {
  const [policies, setPolicies] = useState<Policy[] | null>(null);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [proposed, setProposed] = useState<PolicyChange[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [answeredBy, setAnsweredBy] = useState('');
  const [opened, setOpened] = useState<number | null>(null);

  const reload = useCallback(() => loadPolicies().then(setPolicies).catch((err) => setError(why(err))), []);
  useEffect(() => void reload(), [reload]);

  const send = async () => {
    const said = message.trim();
    if (!said || busy || !policies) return;
    const next: ChatTurn[] = [...turns, { role: 'you', text: said }];
    setTurns(next);
    setMessage('');
    setBusy(true);
    setError('');
    setProposed([]);
    try {
      const answer = await chatAboutPolicies(next, policies);
      setTurns([...next, { role: 'ai', text: answer.reply }]);
      setProposed(answer.changes);
      setAnsweredBy(answer.model);
    } catch (err) {
      setError(why(err));
    } finally {
      setBusy(false);
    }
  };

  const save = async (changes: PolicyChange[]) => {
    setBusy(true);
    setError('');
    let done = 0;
    let ok = false;
    try {
      for (const change of changes) {
        await applyChange(change);
        done += 1;
      }
      ok = true;
    } catch (err) {
      setError(why(err));
    } finally {
      // What could not be saved stays proposed.
      setProposed((p) => (changes === p ? p.slice(done) : p));
      setBusy(false);
      await reload();
    }
    return ok;
  };

  const describe = (c: PolicyChange) => {
    const old = c.action === 'add' ? null : policies?.find((p) => p.id === c.id);
    if (c.action === 'remove') return { head: `Remove: ${old?.title ?? ''}`, body: old?.rule ?? '' };
    return { head: `${c.action === 'add' ? 'New' : 'Change'}: ${c.policy.title} · ${c.policy.carrier || 'every carrier'}${c.policy.active ? '' : ' · off'}`, body: c.policy.rule };
  };

  const open = policies?.find((p) => p.id === opened);
  if (open) {
    return (
      <div className="space-y-3">
        <ModelPickers />
        {error && <p className="panel-surface border-l-4 !border-l-red px-4 py-2 text-sm text-red" role="alert">{error}</p>}
        <PolicyDocument key={open.id} policy={open} onSave={(policy) => save([{ action: 'update', id: open.id, policy }])} onClose={() => { setOpened(null); setError(''); }} />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <ModelPickers />
      {error && <p className="panel-surface border-l-4 !border-l-red px-4 py-2 text-sm text-red" role="alert">{error}</p>}
      <div className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section className="panel-surface flex h-[65vh] flex-col" aria-label="Talk to the AI">
          <h2 className="border-b border-border px-4 py-2.5 text-sm font-semibold text-ink">Say it in your own words</h2>
          <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3">
            {turns.length === 0 && <p className="text-sm text-muted">For example: "if the bol isnt signed hold it". The AI writes it up cleanly, and nothing is saved until you press Apply.</p>}
            {turns.map((t, i) => (
              <p key={i} className={`max-w-[90%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm ${t.role === 'you' ? 'ml-auto bg-accent text-white' : 'bg-surface text-ink'}`}>{t.text}</p>
            ))}
            {answeredBy && !busy && <p className="text-[10px] text-muted">Answered by {answeredBy}</p>}
            {proposed.length > 0 && (
              <div className="space-y-2 rounded-xl border border-accent p-3">
                {proposed.map((c, i) => (
                  <div key={i} className="text-sm">
                    <div className="font-semibold text-ink">{describe(c).head}</div>
                    <PolicyBody rows={describe(c).body.split('\n').map((text) => ({ text, changed: false }))} />
                  </div>
                ))}
                <div className="flex gap-2">
                  <button type="button" className={primary} disabled={busy} onClick={() => void save(proposed)}>Apply</button>
                  <button type="button" className={small} onClick={() => setProposed([])}>Discard</button>
                </div>
              </div>
            )}
            {busy && <p className="text-xs text-muted" role="status">Working…</p>}
          </div>
          <form className="flex flex-wrap gap-2 border-t border-border p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <textarea rows={1} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} className={`${field} min-w-0 flex-1 [field-sizing:content] max-h-40 resize-none`} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="What should be checked, and what should happen?" aria-label="Message to the AI" />
            <MicButton disabled={busy || !policies} value={message} onChange={setMessage} />
            <button type="submit" className={primary} disabled={busy || !message.trim() || !policies}>Send</button>
          </form>
        </section>

        <section className="space-y-2" aria-label="Policies">
          <h2 className="text-sm font-semibold text-ink">Your policies{policies ? ` · ${policies.filter((p) => p.active).length} on` : ''}</h2>
          {policies?.map((p) => (
            <article key={p.id} className={`panel-surface flex gap-3 p-4 ${p.active ? '' : 'opacity-50'}`}>
              <button type="button" role="switch" aria-checked={p.active} aria-label={`${p.title} is on`} title={p.active ? 'On: click to switch off' : 'Off: click to switch on'} disabled={busy} onClick={() => void save([{ action: 'update', id: p.id, policy: { title: p.title, document: p.document, carrier: p.carrier, rule: p.rule, active: !p.active } }])} className={`mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 ${p.active ? 'justify-end bg-accent' : 'justify-start bg-border'}`}>
                <span className="h-4 w-4 rounded-full bg-white shadow" />
              </button>
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpened(p.id)} title="Open this policy">
                <span className="block text-base font-semibold text-ink">{p.title}</span>
                <span className="mt-0.5 line-clamp-2 text-sm text-muted">{p.rule.split('\n').map(parseLine).filter((l) => l.kind !== 'gap').map((l) => l.text).join(' · ')}</span>
                <span className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="text-muted">{checkItems([p]).length} rule{checkItems([p]).length === 1 ? '' : 's'}</span>
                  <span className={`rounded-full px-2 py-px font-semibold ${holdsInvoice(p) ? 'bg-red/10 text-red' : 'bg-yellow/10 text-yellow'}`}>{holdsInvoice(p) ? 'Can put on hold' : 'Flags only'}</span>
                  <span className="text-muted">{p.carrier || 'Every carrier'}</span>
                </span>
              </button>
              <button type="button" className={`${small} self-start hover:!border-red hover:text-red`} onClick={() => window.confirm(`Delete "${p.title}"?`) && void save([{ action: 'remove', id: p.id }])}>Delete</button>
            </article>
          ))}
          {policies?.length === 0 && <p className="panel-surface px-4 py-6 text-center text-sm text-muted">No policies yet. Tell the AI what to check.</p>}
        </section>
      </div>
    </div>
  );
}
