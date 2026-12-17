/** One policy opened up: read it like a page, or edit it with the saved version on the left and the new one on the right. */
import { useState } from 'react';
import { MicButton } from '@/components/MicButton';
import { chatAboutPolicies, type ChatTurn, type Policy, type PolicyDraft } from '@/lib/policies';
import { diffLines, parseLine, type DiffRow } from '@/lib/policyDoc';

const button = 'rounded-lg border border-border px-3 py-1.5 text-xs text-ink hover:border-accent';
const primary = 'rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50';
const field = 'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';

/** The policy's lines as a page: subtitles, rules and, when comparing, a box around what changed. */
export function PolicyBody({ rows, mark }: { rows: DiffRow[]; mark?: 'added' | 'removed' }) {
  return (
    <div className="space-y-1.5 text-[15px] leading-6 text-ink">
      {rows.map((row, i) => {
        const line = parseLine(row.text);
        if (line.kind === 'gap') return <div key={i} className="h-2" />;
        const box = !row.changed || !mark ? '' : mark === 'added' ? 'rounded-md border-2 border-green bg-green/10 px-2' : 'rounded-md border border-red/60 bg-red/10 px-2 line-through';
        if (line.kind === 'heading') return <h4 key={i} className={`pt-3 text-base font-semibold ${box}`}>{line.text}</h4>;
        if (line.kind === 'rule') {
          return (
            <div key={i} className={`flex gap-2 ${box}`}>
              <span className="text-muted">•</span>
              <span className="min-w-0 flex-1">{line.text}</span>
            </div>
          );
        }
        return <p key={i} className={box}>{line.text}</p>;
      })}
    </div>
  );
}

const plain = (text: string): DiffRow[] => text.split('\n').map((t) => ({ text: t, changed: false }));

export function PolicyDocument({ policy, onSave, onClose }: { policy: Policy; onSave: (next: PolicyDraft) => Promise<boolean>; onClose: () => void }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(policy.title);
  const [body, setBody] = useState(policy.rule);
  const [byHand, setByHand] = useState(false);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const diff = diffLines(policy.rule, body);
  const changed = body !== policy.rule || title !== policy.title;

  const ask = async () => {
    const said = message.trim();
    if (!said || busy) return;
    const next: ChatTurn[] = [...turns, { role: 'you', text: said }];
    setTurns(next);
    setMessage('');
    setBusy(true);
    setError('');
    try {
      // The AI is shown the draft on the right, so each request builds on the last.
      const answer = await chatAboutPolicies(next, [{ ...policy, title, rule: body }]);
      setTurns([...next, { role: 'ai', text: answer.reply }]);
      const update = answer.changes.find((c) => c.action === 'update');
      if (update?.action === 'update') {
        setTitle(update.policy.title);
        setBody(update.policy.rule);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    const saved = await onSave({ title: title.trim(), document: policy.document, carrier: policy.carrier, rule: body.trim(), active: policy.active });
    setBusy(false);
    if (saved) onClose();
    else setError('Not saved. See the message above the policies.');
  };

  const close = () => (!changed || window.confirm('Leave without saving your changes?')) && onClose();

  return (
    <div className="panel-surface" role="region" aria-label={policy.title}>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-3">
        <button type="button" className={button} onClick={close}>← All policies</button>
        <span className="text-xs text-muted">{policy.carrier || 'Every carrier'}{policy.active ? '' : ' · switched off'}</span>
        <span className="ml-auto flex gap-2">
          {editing ? (
            <>
              <button type="button" className={button} onClick={() => { setTitle(policy.title); setBody(policy.rule); setEditing(false); }}>Cancel</button>
              <button type="button" className={primary} disabled={busy || !changed || !title.trim() || !body.trim()} onClick={() => void save()}>Save changes</button>
            </>
          ) : (
            <button type="button" className={primary} onClick={() => setEditing(true)}>Edit</button>
          )}
        </span>
      </div>

      {!editing ? (
        <article className="mx-auto max-w-2xl px-6 py-8">
          <h3 className="mb-4 border-b border-border pb-3 text-2xl font-semibold text-ink">{policy.title}</h3>
          <PolicyBody rows={plain(policy.rule)} />
        </article>
      ) : (
        <>
          <div className="grid gap-px bg-border md:grid-cols-2">
            <section className="bg-panel p-5" aria-label="Saved version">
              <div className="mb-2 text-[10px] font-medium uppercase tracking-widest text-label">Saved now</div>
              <h3 className="mb-3 text-xl font-semibold text-ink">{policy.title}</h3>
              <PolicyBody rows={diff.before} mark="removed" />
            </section>
            <section className="bg-panel p-5" aria-label="New version">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[10px] font-medium uppercase tracking-widest text-label">Updated · green is new</span>
                <button type="button" className="text-[11px] text-accent hover:underline" onClick={() => setByHand((v) => !v)}>{byHand ? 'Done typing' : 'Type it myself'}</button>
              </div>
              {byHand ? (
                <div className="space-y-2">
                  <input className={field} maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title" />
                  <textarea className={`${field} font-mono`} rows={14} maxLength={12000} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Policy text" />
                  <p className="text-[11px] text-muted">Start a subtitle with ## and each rule with a dash.</p>
                </div>
              ) : (
                <>
                  <h3 className={`mb-3 text-xl font-semibold text-ink ${title !== policy.title ? 'rounded-md border-2 border-green bg-green/10 px-2' : ''}`}>{title}</h3>
                  <PolicyBody rows={diff.after} mark="added" />
                </>
              )}
            </section>
          </div>
          <div className="space-y-2 border-t border-border p-4">
            {turns.slice(-4).map((t, i) => (
              <p key={i} className={`max-w-[80%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm ${t.role === 'you' ? 'ml-auto bg-accent text-white' : 'bg-surface text-ink'}`}>{t.text}</p>
            ))}
            {busy && <p className="text-xs text-muted" role="status">Working…</p>}
            {error && <p className="text-sm text-red" role="alert">{error}</p>}
            <form className="flex flex-wrap gap-2 sm:[&>input]:flex-1" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
              <textarea rows={1} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} className={`${field} min-w-0 flex-1 [field-sizing:content] max-h-40 resize-none`} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Tell the AI what to change, for example: also hold it if the delivery date is missing" aria-label="Message to the AI" />
              <MicButton disabled={busy} value={message} onChange={setMessage} />
              <button type="submit" className={primary} disabled={busy || !message.trim()}>Send</button>
            </form>
          </div>
        </>
      )}
    </div>
  );
}
