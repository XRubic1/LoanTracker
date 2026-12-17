/** Everything an AI check did, step by step: the pictures it was shown, what it was told, and what it answered. */
import { useState } from 'react';
import { logText, type LogStep } from '@/lib/checkLog';

export function CheckLog({ steps }: { steps: LogStep[] }) {
  const [copied, setCopied] = useState(false);
  const block = 'mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-surface p-2 font-mono text-[10px] text-ink';
  const copy = () =>
    void navigator.clipboard.writeText(logText(steps)).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    });
  return (
    <details className="rounded-lg border border-border p-2">
      <summary className="cursor-pointer font-semibold text-ink">Full log ({steps.length} step{steps.length === 1 ? '' : 's'})</summary>
      <button type="button" onClick={copy} className="mt-2 rounded border border-border px-2 py-0.5 text-[11px] text-ink hover:border-accent">
        {copied ? 'Copied' : 'Copy the log'}
      </button>
      <ol className="mt-2 space-y-3">
        {steps.map((step, i) => (
          <li key={i} className="border-t border-border pt-2">
            <div className="font-semibold text-ink">{i + 1}. {step.title}</div>
            <div className="text-[10px] text-muted">{step.model} · {step.seconds}s · {step.input.toLocaleString('en-US')} tokens in, {step.output.toLocaleString('en-US')} out</div>
            <div className="mt-1 flex flex-wrap gap-2">
              {step.pages.map((p, n) => (
                <figure key={n} className="w-20">
                  {p.image && <img src={`data:image/jpeg;base64,${p.image}`} alt={p.name} className="w-20 border border-border bg-white" />}
                  <figcaption className="break-words text-[10px] text-muted">{p.name}<br />{p.label}</figcaption>
                </figure>
              ))}
            </div>
            <details className="mt-1">
              <summary className="cursor-pointer text-accent">What it was told</summary>
              <pre className={block}>{step.told}</pre>
            </details>
            <details>
              <summary className="cursor-pointer text-accent">What it answered</summary>
              <pre className={block}>{step.answered}</pre>
            </details>
          </li>
        ))}
      </ol>
    </details>
  );
}
