/** What was learned about each broker, for a person to confirm, correct or reject. */
import { useMemo, useState } from 'react';
import { Section } from '@/components/Section';
import type { FactRef, Review } from '@/hooks/useBrokerKnowledge';
import type { RuleBook } from '@/lib/batchReading';
import { cleanHost, registrableDomain } from '@/lib/brokerDomains';
import {
  cleanShape,
  describeShape,
  domainWarning,
  trustedDomains,
  type BrokerFact,
  type FactKind,
  type FactStatus,
} from '@/lib/brokerKnowledge';
import { brokerKey, ruleDomains } from '@/lib/rateConRules';

const inputClass =
  'rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-ink outline-none focus:border-accent';
const SHOWN = 25;

const STATUS: Record<FactStatus, { text: string; tone: string }> = {
  candidate: { text: 'To review', tone: 'text-yellow' },
  confirmed: { text: '✓ Confirmed', tone: 'text-green' },
  rejected: { text: '✗ Rejected', tone: 'text-red' },
  ignored: { text: 'Ignored', tone: 'text-muted' },
};

const KINDS: Record<FactKind, { title: string; placeholder: string; invalid: string; clean: (raw: string) => string | null }> = {
  domain: {
    title: 'Domains',
    placeholder: 'broker.com',
    invalid: 'Enter a domain such as broker.com.',
    clean: (raw) => {
      const host = cleanHost(raw);
      return host ? registrableDomain(host) : null;
    },
  },
  load_format: {
    title: 'Load # formats',
    placeholder: '####### or AB-######',
    invalid: 'Write # for each digit and @ for each letter that changes, such as AB-######.',
    clean: cleanShape,
  },
};

interface Broker {
  key: string;
  name: string;
  facts: BrokerFact[];
  waiting: number;
  seen: number;
}

export function BrokerReviewPanel({
  facts,
  rules,
  review,
  busy,
}: {
  facts: BrokerFact[];
  rules: RuleBook;
  review: Review;
  busy: boolean;
}) {
  const [search, setSearch] = useState('');
  const [waitingOnly, setWaitingOnly] = useState(true);
  const [limit, setLimit] = useState(SHOWN);
  /** What is being typed, by broker and kind. `replaces` is set while correcting a value. */
  const [drafts, setDrafts] = useState<Record<string, { text: string; replaces?: BrokerFact; error?: string }>>({});

  const brokers = useMemo(() => {
    const found = new Map<string, Broker>();
    for (const fact of facts) {
      const broker = found.get(fact.brokerKey) ?? { key: fact.brokerKey, name: fact.brokerName, facts: [], waiting: 0, seen: 0 };
      broker.facts.push(fact);
      if (fact.status === 'candidate') broker.waiting += 1;
      broker.seen = Math.max(broker.seen, fact.invoices);
      found.set(fact.brokerKey, broker);
    }
    return [...found.values()].sort((a, b) => b.seen - a.seen || a.name.localeCompare(b.name));
  }, [facts]);

  /** How many brokers each domain was seen with: a shared one is usually a service, not a broker. */
  const shared = useMemo(() => {
    const count = new Map<string, number>();
    for (const f of facts) if (f.kind === 'domain') count.set(f.value, (count.get(f.value) ?? 0) + 1);
    return count;
  }, [facts]);

  const warnings = useMemo(
    () =>
      new Map(
        facts
          .filter((f) => f.kind === 'domain' && f.status !== 'rejected')
          .map((f) => [JSON.stringify([f.brokerKey, f.value]), domainWarning(f, facts)])
      ),
    [facts]
  );

  const wanted = search.trim().toLowerCase();
  const matching = brokers.filter((b) =>
    wanted
      ? b.name.toLowerCase().includes(wanted) || b.facts.some((f) => f.value.toLowerCase().includes(wanted))
      : !waitingOnly || b.waiting > 0
  );

  const set = (id: string, draft: { text: string; replaces?: BrokerFact; error?: string }) =>
    setDrafts((current) => ({ ...current, [id]: draft }));

  const add = async (broker: Broker, kind: FactKind) => {
    const id = `${broker.key}:${kind}`;
    const draft = drafts[id];
    if (!draft?.text.trim()) return;
    const value = KINDS[kind].clean(draft.text);
    if (!value) {
      set(id, { ...draft, error: KINDS[kind].invalid });
      return;
    }
    const ref: FactRef = { brokerKey: broker.key, brokerName: broker.name, kind, value };
    if (!(await review(ref, 'confirmed'))) return;
    // The corrected value is set aside, not rejected: rejecting would flag it on every rate con.
    if (draft.replaces && draft.replaces.value !== value) await review(draft.replaces, 'ignored');
    set(id, { text: '' });
  };

  const action = 'text-xs text-accent underline disabled:opacity-50';
  const row = (fact: BrokerFact) => {
    const warning = fact.kind === 'domain' ? warnings.get(JSON.stringify([fact.brokerKey, fact.value])) : null;
    const others = fact.kind === 'domain' ? (shared.get(fact.value) ?? 1) - 1 : 0;
    const status = STATUS[fact.status];
    const choose = (text: string, to: FactStatus, title?: string) =>
      fact.status !== to && (
        <button type="button" disabled={busy} title={title} className={action} onClick={() => void review(fact, to)}>
          {text}
        </button>
      );
    return (
      <li key={fact.value} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-1.5">
        <span className="break-all font-mono text-sm text-ink">{fact.value}</span>
        <span className={`text-xs ${status.tone}`} title={fact.reviewedBy ? `By ${fact.reviewedBy}` : undefined}>
          {status.text}
        </span>
        <span className="text-xs tabular-nums text-muted">
          {fact.kind === 'load_format' && `${describeShape(fact.value)}${fact.example ? `, e.g. ${fact.example}` : ''} · `}
          {fact.invoices
            ? `${fact.invoices} invoice${fact.invoices === 1 ? '' : 's'}, ${fact.batches} batch${fact.batches === 1 ? '' : 'es'}`
            : 'added by hand'}
          {others > 0 && ` · also seen with ${others} other broker${others === 1 ? '' : 's'}`}
        </span>
        <span className="ml-auto flex gap-3">
          {choose('Confirm', 'confirmed')}
          {choose('Reject', 'rejected', 'Wrong or fraudulent: flag it wherever it appears')}
          {choose('Ignore', 'ignored', 'Harmless, but not this broker’s')}
          {fact.status !== 'candidate' && choose('Reset', 'candidate', 'Back to unreviewed')}
          <button
            type="button"
            disabled={busy}
            className={action}
            title="Type the right value; this one is set aside"
            onClick={() => set(`${fact.brokerKey}:${fact.kind}`, { text: fact.value, replaces: fact })}
          >
            Correct
          </button>
        </span>
        {warning && fact.status !== 'ignored' && <span className="w-full text-xs text-red">⚠ {warning}</span>}
      </li>
    );
  };

  return (
    <div className="space-y-3">
      <div className="panel-surface flex flex-wrap items-center gap-3 px-4 py-3">
        <input
          aria-label="Search brokers"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setLimit(SHOWN);
          }}
          placeholder="Search a broker or domain"
          className={`${inputClass} w-[260px]`}
        />
        <label className="flex items-center gap-2 text-xs text-muted">
          <input type="checkbox" checked={waitingOnly} onChange={(e) => setWaitingOnly(e.target.checked)} />
          Only brokers with something to review
        </label>
        <span className="ml-auto text-xs tabular-nums text-muted">
          {brokers.length} brokers · {brokers.filter((b) => b.waiting > 0).length} to review
        </span>
      </div>

      {matching.length === 0 && (
        <p className="panel-surface px-4 py-6 text-center text-sm text-muted">
          {brokers.length === 0 ? 'Nothing learned yet. Start on the Learn from batches tab.' : 'No broker to show.'}
        </p>
      )}

      {matching.slice(0, limit).map((broker) => {
        const taught = ruleDomains(rules[broker.key]?.domain);
        const trusted = trustedDomains(broker.name, facts, taught).filter((d) => !broker.facts.some((f) => f.value === d));
        return (
          <Section key={broker.key} title={broker.name} count={broker.waiting || undefined}>
            <div className="space-y-3">
              {(Object.keys(KINDS) as FactKind[]).map((kind) => {
                const id = `${broker.key}:${kind}`;
                const draft = drafts[id] ?? { text: '' };
                const mine = broker.facts
                  .filter((f) => f.kind === kind)
                  .sort((a, b) => b.invoices - a.invoices || a.value.localeCompare(b.value));
                return (
                  <div key={kind}>
                    <div className="text-[10px] font-medium uppercase tracking-widest text-label">{KINDS[kind].title}</div>
                    {mine.length === 0 && (kind !== 'domain' || trusted.length === 0) && <p className="text-xs text-muted">None seen.</p>}
                    <ul className="divide-y divide-border">{mine.map(row)}</ul>
                    {kind === 'domain' &&
                      trusted.map((d) => (
                        <p key={d} className="py-1 text-xs text-muted">
                          <span className="font-mono text-sm text-ink">{d}</span> <span className="text-green">✓ Taught on the rate con</span>
                        </p>
                      ))}
                    <form
                      className="mt-1 flex flex-wrap items-center gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void add(broker, kind);
                      }}
                    >
                      <input
                        aria-label={`${KINDS[kind].title} of ${broker.name}`}
                        value={draft.text}
                        onChange={(e) => set(id, { ...draft, text: e.target.value, error: undefined })}
                        placeholder={KINDS[kind].placeholder}
                        className={`${inputClass} w-[220px] font-mono`}
                      />
                      <button type="submit" disabled={busy || !draft.text.trim()} className={action}>
                        {draft.replaces ? `Save instead of ${draft.replaces.value}` : 'Add as confirmed'}
                      </button>
                      {draft.replaces && (
                        <button type="button" className="text-xs text-muted underline" onClick={() => set(id, { text: '' })}>
                          Cancel
                        </button>
                      )}
                      {draft.error && <span className="text-xs text-red">{draft.error}</span>}
                    </form>
                  </div>
                );
              })}
            </div>
          </Section>
        );
      })}

      {matching.length > limit && (
        <button type="button" onClick={() => setLimit(limit + SHOWN)} className="w-full border border-border py-2 text-xs text-accent">
          Show more ({matching.length - limit} left)
        </button>
      )}

      <AddBroker
        busy={busy}
        add={async (name, domain) => {
          const ok = await review({ brokerKey: brokerKey(name), brokerName: name, kind: 'domain', value: domain }, 'confirmed');
          if (ok) setSearch(name);
          return ok;
        }}
      />
    </div>
  );
}

/** A broker not seen in any batch yet, with the domain already known to be theirs. */
function AddBroker({ add, busy }: { add: (name: string, domain: string) => Promise<boolean>; busy: boolean }) {
  const [name, setName] = useState('');
  const [domain, setDomain] = useState('');
  const [error, setError] = useState('');
  return (
    <form
      className="panel-surface flex flex-wrap items-center gap-2 px-4 py-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const value = KINDS.domain.clean(domain);
        if (!brokerKey(name) || !value) {
          setError('Enter the broker’s name as the portal has it, and a domain such as broker.com.');
          return;
        }
        setError('');
        if (await add(name.trim(), value)) {
          setName('');
          setDomain('');
        }
      }}
    >
      <span className="text-[10px] font-medium uppercase tracking-widest text-label">Add a known broker</span>
      <input aria-label="Broker name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name as in the portal" className={`${inputClass} w-[220px]`} />
      <input aria-label="Broker domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="broker.com" className={`${inputClass} w-[180px] font-mono`} />
      <button type="submit" disabled={busy || !name.trim() || !domain.trim()} className="text-xs text-accent underline disabled:opacity-50">
        Add as confirmed
      </button>
      {error && <span className="text-xs text-red">{error}</span>}
    </form>
  );
}
