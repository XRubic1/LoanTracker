/**
 * What the Daily check has learned about each broker from people's decisions: which are wrong most, which the check
 * missed, which raise the most false alarms, and which mix-ups and accepted pairs it remembers.
 */
import { useEffect, useMemo, useState } from 'react';
import { Section } from '@/components/Section';
import { loadVerdicts } from '@/lib/batchMonitorDb';
import type { BrokerFact } from '@/lib/brokerKnowledge';
import { brokerRecords, mixups, verdictStats, type BrokerRecord, type VerdictRow } from '@/lib/verdicts';
import { brokerKey } from '@/lib/rateConRules';

const DAYS = 180;
type Sort = 'wrong' | 'missed' | 'falseAlarms' | 'name';

const Board = ({ title, rows, count, note }: { title: string; rows: BrokerRecord[]; count: (r: BrokerRecord) => number; note: (r: BrokerRecord) => string }) => (
  <div className="rounded-xl border border-border px-3 py-2">
    <div className="mb-1 text-[10px] font-medium uppercase tracking-widest text-label">{title}</div>
    {rows.filter((r) => count(r) > 0).length === 0 ? (
      <p className="text-xs text-muted">Nothing yet.</p>
    ) : (
      rows
        .filter((r) => count(r) > 0)
        .sort((a, b) => count(b) - count(a))
        .slice(0, 6)
        .map((r) => (
          <div key={r.brokerKey} className="flex items-baseline gap-2 py-0.5 text-xs">
            <span className="w-6 shrink-0 text-right font-bold tabular-nums text-ink">{count(r)}</span>
            <span className="min-w-0 flex-1 truncate text-ink" title={r.name}>{r.name}</span>
            <span className="shrink-0 text-muted">{note(r)}</span>
          </div>
        ))
    )}
  </div>
);

export function BrokerRecordPanel({ facts }: { facts: BrokerFact[] }) {
  const [rows, setRows] = useState<VerdictRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>('wrong');

  useEffect(() => {
    let alive = true;
    const since = new Date(Date.now() - DAYS * 86_400_000).toISOString().slice(0, 10);
    loadVerdicts(since)
      .then((r) => alive && setRows(r))
      .catch((err) => alive && setError(err instanceof Error ? err.message : 'Could not load the record'));
    return () => {
      alive = false;
    };
  }, []);

  const records = useMemo(() => brokerRecords(rows, brokerKey), [rows]);
  const stats = useMemo(() => verdictStats(rows), [rows]);
  const pairs = useMemo(() => mixups(rows), [rows]);
  const known = useMemo(() => {
    const out = new Map<string, { domains: number; formats: number }>();
    for (const f of facts) {
      if (f.status !== 'confirmed') continue;
      const one = out.get(f.brokerKey) ?? { domains: 0, formats: 0 };
      if (f.kind === 'domain') one.domains += 1;
      else one.formats += 1;
      out.set(f.brokerKey, one);
    }
    return out;
  }, [facts]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return records
      .filter((r) => !q || r.name.toLowerCase().includes(q))
      .sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : b[sort] - a[sort] || a.name.localeCompare(b.name)));
  }, [records, search, sort]);

  const decided = stats.redDecided + stats.amberDecided;
  const mixed = pairs.filter((p) => p.wrong >= 1 && p.ok === 0);
  const accepted = pairs.filter((p) => p.ok >= 2 && p.wrong === 0);

  return (
    <Section title="Daily check record">
      <div className="space-y-3 text-xs">
        {error && <p className="text-yellow">{error}</p>}
        <p className="text-muted">
          From what people decided in the last {DAYS} days: {decided} flagged invoice{decided === 1 ? '' : 's'} decided
          {stats.redDecided > 0 ? ` (${Math.round((stats.redReal / stats.redDecided) * 100)}% of the red ones were real)` : ''}, {stats.sampled} spot check{stats.sampled === 1 ? '' : 's'} done
          {stats.sampled > 0 ? ` (${stats.sampledWrong} wrong broker${stats.sampledWrong === 1 ? '' : 's'} missed)` : ''}.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Board title="Wrong most often" rows={records} count={(r) => r.wrong + r.missed} note={(r) => `${r.clients} client${r.clients === 1 ? '' : 's'}${r.topKind ? ` · ${r.topKind.replace(/_/g, ' ')}` : ''}`} />
          <Board title="Missed by the check" rows={records} count={(r) => r.missed} note={(r) => `in ${r.sampled} spot check${r.sampled === 1 ? '' : 's'}`} />
          <Board title="Most false alarms" rows={records} count={(r) => r.falseAlarms} note={(r) => `${r.wrong} real`} />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-border px-3 py-2">
            <div className="mb-1 text-[10px] font-medium uppercase tracking-widest text-label">Known mix-ups (flagged at once)</div>
            {mixed.length === 0 ? <p className="text-muted">None yet. Press “wrong broker” on a flagged row to start one.</p> : mixed.slice(0, 8).map((p) => (
              <div key={`${p.brokerKey}:${p.signature}`} className="truncate py-0.5 text-ink" title={`${p.name}: ${p.signature}`}>
                <span className="mr-2 font-bold tabular-nums">{p.wrong}×</span>{p.name} <span className="text-muted">with {p.signature.startsWith('name:') ? `another company (${p.signature.slice(5)})` : p.signature}</span>
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-border px-3 py-2">
            <div className="mb-1 text-[10px] font-medium uppercase tracking-widest text-label">Accepted pairs (not flagged again)</div>
            {accepted.length === 0 ? <p className="text-muted">None yet. A pair marked fine twice is accepted.</p> : accepted.slice(0, 8).map((p) => (
              <div key={`${p.brokerKey}:${p.signature}`} className="truncate py-0.5 text-ink" title={`${p.name}: ${p.signature}`}>
                <span className="mr-2 font-bold tabular-nums">{p.ok}×</span>{p.name} <span className="text-muted">with {p.signature.startsWith('name:') ? `another company (${p.signature.slice(5)})` : p.signature}</span>
              </div>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search a broker" aria-label="Search a broker" className="w-56 rounded-lg border border-border bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-accent" />
            <label className="flex items-center gap-1 text-muted">
              Sort by
              <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="rounded-lg border border-border bg-surface px-2 py-1 text-xs text-ink">
                <option value="wrong">Confirmed wrong</option>
                <option value="missed">Missed</option>
                <option value="falseAlarms">False alarms</option>
                <option value="name">Name</option>
              </select>
            </label>
            <span className="text-muted">{shown.length} broker{shown.length === 1 ? '' : 's'} with decisions</span>
          </div>
          {shown.length > 0 && (
            <div className="max-h-72 overflow-auto rounded-xl border border-border">
              <table className="w-full text-[11px]">
                <thead className="sticky top-0 bg-surface text-left text-[10px] uppercase tracking-widest text-label">
                  <tr>
                    <th className="px-3 py-1 font-medium">Broker</th>
                    <th className="px-2 py-1 text-right font-medium">Wrong</th>
                    <th className="px-2 py-1 text-right font-medium">Missed</th>
                    <th className="px-2 py-1 text-right font-medium">False alarms</th>
                    <th className="px-2 py-1 text-right font-medium">Clients</th>
                    <th className="px-2 py-1 font-medium">Last wrong</th>
                    <th className="px-2 py-1 text-right font-medium">Domains</th>
                    <th className="px-2 py-1 text-right font-medium">Load formats</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.brokerKey} className="border-t border-border">
                      <td className="max-w-[260px] truncate px-3 py-0.5 text-ink" title={r.name}>{r.name}</td>
                      <td className={`px-2 py-0.5 text-right tabular-nums ${r.wrong ? 'font-bold text-red' : 'text-muted'}`}>{r.wrong}</td>
                      <td className={`px-2 py-0.5 text-right tabular-nums ${r.missed ? 'font-bold text-red' : 'text-muted'}`}>{r.missed}<span className="text-muted">/{r.sampled}</span></td>
                      <td className="px-2 py-0.5 text-right tabular-nums text-muted">{r.falseAlarms}</td>
                      <td className="px-2 py-0.5 text-right tabular-nums text-muted">{r.clients}</td>
                      <td className="px-2 py-0.5 text-muted">{r.lastWrong ?? '–'}</td>
                      <td className="px-2 py-0.5 text-right tabular-nums text-muted">{known.get(r.brokerKey)?.domains ?? 0}</td>
                      <td className="px-2 py-0.5 text-right tabular-nums text-muted">{known.get(r.brokerKey)?.formats ?? 0}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </Section>
  );
}
