/** Domains left out for every broker: a payment or tracking service that is on many brokers' rate cons. */
import { useState } from 'react';
import { Section } from '@/components/Section';
import { parseDomains } from '@/lib/brokerList';
import type { IgnoredDomain } from '@/lib/ignoredDomainsDb';

const inputClass = 'min-w-0 border border-border bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent';
const action = 'text-xs text-accent underline disabled:opacity-50';

export function IgnoredDomainsPanel({
  ignored,
  busy,
  onChange,
}: {
  ignored: IgnoredDomain[];
  busy: boolean;
  /** Add (true) or remove (false) a domain. Resolves to whether it was saved. */
  onChange: (domain: string, ignore: boolean) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    const { domains, bad } = parseDomains(text);
    if (domains.length === 0 || bad.length > 0) {
      setProblem(bad.length ? `Not a domain: ${bad.join(', ')}` : 'Enter a domain or email address such as triumphpay.com.');
      return;
    }
    for (const domain of domains) if (!(await onChange(domain, true))) return;
    setText('');
    setProblem(null);
  };

  return (
    <Section title="Ignored for every broker" count={String(ignored.length)}>
      <div className="space-y-3">
        <p className="text-sm text-muted">
          A domain here is left out wherever rate cons are read: it is never learned for a broker, never approved, never flagged, and not
          shown on an invoice. Use it for a payment or tracking service that appears on many brokers&rsquo; rate cons.
        </p>
        <form onSubmit={(e) => void add(e)} className="flex flex-wrap items-center gap-2">
          <input
            aria-label="Domain to ignore for every broker"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setProblem(null);
            }}
            placeholder="triumphpay.com"
            className={`${inputClass} w-[260px] font-mono`}
          />
          <button type="submit" disabled={busy || !text.trim()} className={action}>
            Ignore everywhere
          </button>
          {problem && <span className="w-full text-xs text-red">{problem}</span>}
        </form>
        {ignored.length === 0 ? (
          <p className="text-xs text-muted">None yet.</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {ignored.map((d) => (
              <li
                key={d.domain}
                className="inline-flex items-center gap-1.5 border border-border px-1.5 py-0.5 text-xs"
                title={[d.note, d.addedBy ? `Added by ${d.addedBy}` : null].filter(Boolean).join(' · ') || undefined}
              >
                <span className="break-all font-mono text-ink">{d.domain}</span>
                <button type="button" disabled={busy} className="text-xs text-red underline disabled:opacity-50" onClick={() => void onChange(d.domain, false)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}
