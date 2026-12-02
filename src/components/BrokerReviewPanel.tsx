/** Every broker in one compact list, for approving and setting their domains. */
import { useMemo, useState } from 'react';
import type { FactRef, Review } from '@/hooks/useBrokerKnowledge';
import type { RuleBook } from '@/lib/batchReading';
import { parseDomains, type KnownBroker } from '@/lib/brokerList';
import {
  cleanShape,
  describeShape,
  domainWarning,
  type BrokerFact,
  type FactKind,
  type FactStatus,
} from '@/lib/brokerKnowledge';
import { brokerRows, filterRows, FILTERS, type BrokerFilter, type BrokerRow } from '@/lib/brokerRows';
import type { BrokerLogo } from '@/lib/logoMatch';
import { brokerKey } from '@/lib/rateConRules';

const inputClass =
  'border border-border bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent';
/** Lines shown before "Show more". */
const SHOWN = 60;

const STATUS: Record<FactStatus, { text: string; tone: string }> = {
  candidate: { text: 'To approve', tone: 'text-yellow' },
  confirmed: { text: '✓ Approved', tone: 'text-green' },
  rejected: { text: '✗ Rejected', tone: 'text-red' },
  ignored: { text: 'Ignored', tone: 'text-muted' },
};

const KINDS: Record<FactKind, { title: string; placeholder: string; invalid: string; clean: (raw: string) => string | null }> = {
  domain: {
    title: 'Known email domains',
    placeholder: 'broker.com, pay@broker-two.com',
    invalid: 'Enter domains or email addresses such as broker.com.',
    clean: (raw) => {
      const { domains, bad } = parseDomains(raw);
      return domains.length === 1 && bad.length === 0 ? domains[0] : null;
    },
  },
  load_format: {
    title: 'Load # formats',
    placeholder: '####### or AB-######',
    invalid: 'Write # for each digit and @ for each letter that changes, such as AB-######.',
    clean: cleanShape,
  },
};

/** What an automatically approved domain says when pointed at. */
const autoTitle = (fact: BrokerFact) =>
  `Approved automatically: seen on ${fact.invoices || 'most'} of this broker’s paid invoices. Reject it if it is wrong`;

type Draft ={ text: string; replaces?: BrokerFact; error?: string };

export function BrokerReviewPanel({
  facts,
  known,
  logos,
  rules,
  review,
  busy,
  initialSearch = '',
  onIgnoreEverywhere,
}: {
  /** Every broker that has come through, whether or not anything was learned about it. */
  known: KnownBroker[];
  logos: BrokerLogo[];
  facts: BrokerFact[];
  rules: RuleBook;
  review: Review;
  busy: boolean;
  initialSearch?: string;
  /** Leave a domain out for every broker. */
  onIgnoreEverywhere?: (domain: string) => Promise<boolean>;
}) {
  const [search, setSearch] = useState(initialSearch);
  const [filter, setFilter] = useState<BrokerFilter>('all');
  const [limit, setLimit] = useState(SHOWN);
  /** Brokers whose details are open. */
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  /** What is being typed, by broker and kind. `replaces` is set while correcting a value. */
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});

  const rows = useMemo(() => brokerRows(known, facts, rules), [known, facts, rules]);
  const matching = filterRows(rows, filter, search);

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
  const warningOf = (fact: BrokerFact) => (fact.kind === 'domain' ? warnings.get(JSON.stringify([fact.brokerKey, fact.value])) : null);

  const set = (id: string, draft: Draft) => setDrafts((current) => ({ ...current, [id]: draft }));

  const add = async (broker: BrokerRow, kind: FactKind) => {
    const id = `${broker.key}:${kind}`;
    const draft = drafts[id];
    if (!draft?.text.trim()) return;
    // Several domains may be typed at once; a load format is one.
    const several = kind === 'domain' ? parseDomains(draft.text) : null;
    const one = several ? null : KINDS[kind].clean(draft.text);
    const values = several ? (several.bad.length ? [] : several.domains) : one ? [one] : [];
    if (values.length === 0) {
      set(id, { ...draft, error: several?.bad.length ? `Not a domain: ${several.bad.join(', ')}` : KINDS[kind].invalid });
      return;
    }
    for (const value of values) {
      const ref: FactRef = { brokerKey: broker.key, brokerName: broker.name, kind, value };
      if (!(await review(ref, 'confirmed'))) return;
    }
    // The corrected value is set aside, not rejected: rejecting would flag it on every rate con.
    if (draft.replaces && !values.includes(draft.replaces.value)) await review(draft.replaces, 'ignored');
    set(id, { text: '' });
  };

  const action = 'text-xs text-accent underline disabled:opacity-50';

  const addForm = (broker: BrokerRow, kind: FactKind) => {
    const id = `${broker.key}:${kind}`;
    const draft = drafts[id] ?? { text: '' };
    return (
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void add(broker, kind);
        }}
      >
        <input
          aria-label={`${KINDS[kind].title} of ${broker.name}`}
          value={draft.text}
          onChange={(e) => set(id, { ...draft, text: e.target.value, error: undefined })}
          placeholder={kind === 'domain' ? 'broker.com' : KINDS[kind].placeholder}
          className={`${inputClass} min-w-0 flex-1 font-mono`}
        />
        <button type="submit" disabled={busy || !draft.text.trim()} className={action}>
          {draft.replaces ? `Replace ${draft.replaces.value}` : 'Add'}
        </button>
        {draft.replaces && (
          <button type="button" className="text-xs text-muted underline" onClick={() => set(id, { text: '' })}>
            Cancel
          </button>
        )}
        {draft.error && <span className="w-full text-xs text-red">{draft.error}</span>}
      </form>
    );
  };

  /** The domains of one line: approved ones, those waiting with their two choices, and rejected ones. */
  const chips = (broker: BrokerRow) => {
    const chip = 'inline-flex max-w-full items-center gap-1.5 border px-1.5 py-0.5 text-xs';
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {broker.trusted.map((domain) => {
          const auto = broker.auto.find((f) => f.value === domain);
          return (
            <span
              key={domain}
              className={`${chip} border-border`}
              title={auto ? autoTitle(auto) : undefined}
            >
              <span className="font-semibold text-green" aria-label="Approved">
                ✓
              </span>
              <span className="break-all font-mono text-ink">{domain}</span>
              {auto && (
                <>
                  <span className="border border-border px-1 text-[10px] font-medium uppercase tracking-widest text-label">auto</span>
                  <button type="button" disabled={busy} className="text-xs text-red underline disabled:opacity-50" onClick={() => void review(auto, 'rejected')}>
                    Reject
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="text-xs text-muted underline disabled:opacity-50"
                    title="Harmless, but not this broker’s"
                    onClick={() => void review(auto, 'ignored')}
                  >
                    Ignore
                  </button>
                </>
              )}
            </span>
          );
        })}
        {broker.pending.map((fact) => {
          const warning = warningOf(fact);
          return (
            <span
              key={fact.value}
              className={`${chip} ${warning ? 'border-[var(--color-red)]' : 'border-[var(--color-yellow)]'}`}
              title={warning ?? `Seen on ${fact.invoices} invoice${fact.invoices === 1 ? '' : 's'}, not approved yet`}
            >
              <span className={`font-semibold ${warning ? 'text-red' : 'text-yellow'}`} aria-label={warning ? 'Warning' : 'To approve'}>
                {warning ? '⚠' : '?'}
              </span>
              <span className="break-all font-mono text-ink">{fact.value}</span>
              <button type="button" disabled={busy} className={action} onClick={() => void review(fact, 'confirmed')}>
                Approve
              </button>
              <button
                type="button"
                disabled={busy}
                className="text-xs text-red underline disabled:opacity-50"
                onClick={() => void review(fact, 'rejected')}
              >
                Reject
              </button>
              {onIgnoreEverywhere && (
                <button
                  type="button"
                  disabled={busy}
                  className="text-xs text-muted underline disabled:opacity-50"
                  title="Leave this domain out for every broker, such as a payment service on many rate cons"
                  onClick={() => void onIgnoreEverywhere(fact.value)}
                >
                  Ignore everywhere
                </button>
              )}
            </span>
          );
        })}
        {broker.rejected.map((fact) => (
          <span key={fact.value} className={`${chip} border-[var(--color-red)] bg-tag-overdue text-tag-overdue-fg`} title="Rejected">
            <span aria-label="Rejected">✗</span>
            <span className="break-all font-mono line-through">{fact.value}</span>
          </span>
        ))}
        {broker.trusted.length === 0 && <span className="text-xs font-semibold text-yellow">Needs a domain</span>}
      </div>
    );
  };

  /** One learned domain or format with every choice about it, in the details. */
  const factLine = (fact: BrokerFact) => {
    const warning = warningOf(fact);
    const others = fact.kind === 'domain' ? (shared.get(fact.value) ?? 1) - 1 : 0;
    const status = STATUS[fact.status];
    const choose = (text: string, to: FactStatus, title?: string) =>
      fact.status !== to && (
        <button type="button" disabled={busy} title={title} className={action} onClick={() => void review(fact, to)}>
          {text}
        </button>
      );
    return (
      <li key={`${fact.kind}:${fact.value}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-1">
        <span className="break-all font-mono text-xs text-ink">{fact.value}</span>
        <span
          className={`text-xs ${status.tone}`}
          title={fact.status === 'confirmed' && fact.auto ? autoTitle(fact) : fact.reviewedBy ? `By ${fact.reviewedBy}` : undefined}
        >
          {status.text}
          {fact.status === 'confirmed' && fact.auto && ' (auto)'}
        </span>
        <span className="text-xs tabular-nums text-muted">
          {fact.kind === 'load_format' && `${describeShape(fact.value)}${fact.example ? `, e.g. ${fact.example}` : ''} · `}
          {fact.invoices
            ? `${fact.invoices} invoice${fact.invoices === 1 ? '' : 's'}, ${fact.batches} batch${fact.batches === 1 ? '' : 'es'}`
            : 'added by hand'}
          {others > 0 && ` · also seen with ${others} other broker${others === 1 ? '' : 's'}`}
        </span>
        <span className="ml-auto flex gap-3">
          {choose('Approve', 'confirmed')}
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

  const details = (broker: BrokerRow) => {
    const mine = logos.filter((l) => l.brokerKey === broker.key);
    /** Domains taught on a rate con that nothing here has decided about. */
    const taughtOnly = broker.trusted.filter((d) => !broker.facts.some((f) => f.kind === 'domain' && f.value === d));
    return (
      <div className="space-y-3">
        {mine.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-medium uppercase tracking-widest text-label">Logos</span>
            {mine.map((l) => (
              <img key={l.id} src={l.image} alt={`Logo of ${broker.name}`} className="h-8 max-w-[140px] border border-border bg-white object-contain" />
            ))}
          </div>
        )}
        {(Object.keys(KINDS) as FactKind[]).map((kind) => {
          const list = broker.facts
            .filter((f) => f.kind === kind)
            .sort((a, b) => b.invoices - a.invoices || a.value.localeCompare(b.value));
          return (
            <div key={kind}>
              <div className="text-[10px] font-medium uppercase tracking-widest text-label">{KINDS[kind].title}</div>
              {list.length === 0 && (kind !== 'domain' || taughtOnly.length === 0) && <p className="text-xs text-muted">None seen.</p>}
              <ul className="divide-y divide-border">{list.map(factLine)}</ul>
              {kind === 'domain' &&
                taughtOnly.map((domain) => (
                  <div key={domain} className="flex flex-wrap items-baseline gap-x-3 py-1 text-xs">
                    <span className="font-mono text-ink">{domain}</span>
                    <span className="text-green">✓ Taught on the rate con</span>
                    <button
                      type="button"
                      disabled={busy}
                      className={`${action} ml-auto`}
                      onClick={() => void review({ brokerKey: broker.key, brokerName: broker.name, kind: 'domain', value: domain }, 'rejected')}
                    >
                      Reject
                    </button>
                  </div>
                ))}
              {/* Domains are added on the line itself; formats and corrections are typed here. */}
              {(kind === 'load_format' || drafts[`${broker.key}:${kind}`]?.replaces) && (
                <div className="mt-1 max-w-[420px]">{addForm(broker, kind)}</div>
              )}
            </div>
          );
        })}
      </div>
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
          className={`${inputClass} w-[240px] py-1.5`}
        />
        <div className="filter-group" role="group" aria-label="Show">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => {
                setFilter(f.id);
                setLimit(SHOWN);
              }}
              className={`filter-btn !px-3 !py-1 !text-xs ${filter === f.id ? 'filter-btn-active' : ''}`}
            >
              {f.name} <span className="tabular-nums text-muted">{rows.filter(f.has).length}</span>
            </button>
          ))}
        </div>
        <button type="button" className={`${action} ml-auto`} onClick={() => setAdding(!adding)}>
          {adding ? 'Close' : '+ Add broker'}
        </button>
      </div>

      {adding && (
        <AddBroker
          busy={busy}
          add={async (name, domain) => {
            const ok = await review({ brokerKey: brokerKey(name), brokerName: name, kind: 'domain', value: domain }, 'confirmed');
            if (ok) {
              setSearch(name);
              setFilter('all');
              setAdding(false);
            }
            return ok;
          }}
        />
      )}

      {matching.length === 0 ? (
        <p className="panel-surface px-4 py-6 text-center text-sm text-muted">
          {rows.length === 0 ? 'No broker yet. Read a batch, or add one above.' : 'No broker in this list.'}
        </p>
      ) : (
        <div className="panel-surface overflow-x-auto">
          <table className="w-full min-w-[720px] table-fixed text-sm" data-no-sort>
            <colgroup>
              <col className="w-[26%]" />
              <col className="w-[46%]" />
              <col className="w-[20%]" />
              <col className="w-[8%]" />
            </colgroup>
            <thead>
              <tr className="border-b border-border bg-surface">
                {['Broker', 'Domains', 'Add domain', ''].map((h, i) => (
                  <th key={i} className="px-3 py-1.5 text-left text-[10px] font-medium uppercase tracking-widest text-label">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            {matching.slice(0, limit).map((broker) => {
              const shown = open.has(broker.key);
              return (
                <tbody key={broker.key} className="border-b border-border last:border-b-0">
                  <tr className="row-hover align-middle">
                    <td className="break-words px-3 py-1.5 text-xs font-semibold text-ink">{broker.name}</td>
                    <td className="px-3 py-1.5">{chips(broker)}</td>
                    <td className="px-3 py-1.5">{addForm(broker, 'domain')}</td>
                    <td className="px-3 py-1.5 text-right">
                      <button
                        type="button"
                        aria-expanded={shown}
                        aria-label={`Details of ${broker.name}`}
                        className="px-2 py-1 text-xs text-muted hover:text-ink"
                        onClick={() =>
                          setOpen((current) => {
                            const next = new Set(current);
                            if (!next.delete(broker.key)) next.add(broker.key);
                            return next;
                          })
                        }
                      >
                        {shown ? '▾' : '▸'}
                      </button>
                    </td>
                  </tr>
                  {shown && (
                    <tr>
                      <td colSpan={4} className="bg-surface px-4 py-3">
                        {details(broker)}
                      </td>
                    </tr>
                  )}
                </tbody>
              );
            })}
          </table>
        </div>
      )}

      {matching.length > limit && (
        <button type="button" onClick={() => setLimit(limit + SHOWN)} className="w-full border border-border py-2 text-xs text-accent">
          Show more ({matching.length - limit} left)
        </button>
      )}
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
      <span className="text-[10px] font-medium uppercase tracking-widest text-label">New broker</span>
      <input aria-label="Broker name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name as in the portal" className={`${inputClass} w-[220px]`} />
      <input aria-label="Broker domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="broker.com" className={`${inputClass} w-[180px] font-mono`} />
      <button type="submit" disabled={busy || !name.trim() || !domain.trim()} className="text-xs text-accent underline disabled:opacity-50">
        Add and approve
      </button>
      {error && <span className="text-xs text-red">{error}</span>}
    </form>
  );
}
