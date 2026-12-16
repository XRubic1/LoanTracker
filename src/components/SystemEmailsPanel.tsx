/** The email addresses the portal's broker search holds for each broker, as pulled and kept. */
import { brokerAddresses } from '@/lib/contactFormat';
import { useMemo, useState } from 'react';
import { Section } from '@/components/Section';
import type { SystemDomains } from '@/lib/systemDomains';

const inputClass = 'w-[240px] border border-border bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent';
const th = 'py-1 text-left text-[10px] font-medium uppercase tracking-widest text-label';

const day = (iso: string) => (iso ? new Date(iso).toLocaleDateString() : '');

export function SystemEmailsPanel({ rows }: { rows: Record<string, SystemDomains> }) {
  const [search, setSearch] = useState('');
  const [onlyEmpty, setOnlyEmpty] = useState(false);
  const all = useMemo(() => Object.values(rows).sort((a, b) => a.brokerName.localeCompare(b.brokerName)), [rows]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return all.filter((r) => (!onlyEmpty || brokerAddresses(r.emails).length === 0) && (!q || `${r.brokerName} ${r.emails.join(' ')}`.toLowerCase().includes(q)));
  }, [all, search, onlyEmpty]);
  const none = all.filter((r) => brokerAddresses(r.emails).length === 0).length;

  return (
    <Section title="System email" count={String(all.length)}>
      <div className="space-y-3">
        <p className="text-xs text-muted">
          The addresses the portal’s broker search holds for each broker, pulled once when a batch is checked. A rate con that shows none of
          their domains is flagged to check the broker.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <input aria-label="Search system emails" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search broker or email" className={inputClass} />
          <label className="flex items-center gap-1.5 text-xs text-muted">
            <input type="checkbox" checked={onlyEmpty} onChange={(e) => setOnlyEmpty(e.target.checked)} />
            Only brokers with no email ({none})
          </label>
        </div>
        {all.length === 0 ? (
          <p className="text-xs text-muted">None yet. Brokers are added as batches are checked.</p>
        ) : shown.length === 0 ? (
          <p className="text-xs text-muted">No match.</p>
        ) : (
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full text-xs">
              <thead>
                <tr>
                  <th className={th}>Broker</th>
                  <th className={th}>Email in the system</th>
                  <th className={th}>Domain</th>
                  <th className={`${th} text-right`}>Pulled</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.brokerKey} className="border-t border-border align-top text-ink">
                    <td className="py-1 pr-3">{r.brokerName}</td>
                    <td className="break-all py-1 pr-3 font-mono">
                      {brokerAddresses(r.emails).length ? brokerAddresses(r.emails).map((e) => <div key={e}>{e}</div>) : <span className="font-sans text-muted">none in the system</span>}
                    </td>
                    <td className="py-1 pr-3 font-mono">{r.domains.length ? r.domains.join(', ') : <span className="font-sans text-muted">–</span>}</td>
                    <td className="py-1 text-right tabular-nums text-muted">{day(r.checkedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Section>
  );
}
