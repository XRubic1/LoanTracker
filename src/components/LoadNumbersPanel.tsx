/**
 * Load numbers per broker. Type broker names: it goes through the clients, finds each broker's paid invoices, takes
 * the load numbers the portal holds for them, and learns what each broker's load numbers look like. The Daily check
 * then flags a load number that fits another broker's format and not the billed broker's.
 */
import { useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/Badge';
import { Section } from '@/components/Section';
import { describeShape, loadShape, type BrokerFact, type Sighting } from '@/lib/brokerKnowledge';
import { recordSightings, reviewFact } from '@/lib/brokerKnowledgeDb';
import { mergeCarrierBrokers, splitInvoices } from '@/lib/history';
import { prefixShape, refinedShapes, summariseLoads, trustedShapes, type ShapeCount } from '@/lib/loadNumbers';
import { fetchCarrierBrokers, searchPortalInvoices, type PortalAccount } from '@/lib/portalUpload';
import { brokerKey } from '@/lib/rateConRules';

const inputClass = 'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
/** Paid load numbers wanted for each broker. */
const WANTED = 30;

interface Row {
  key: string;
  /** The name as the portal writes it (the first one found). */
  name: string;
  loads: string[];
}

export function LoadNumbersPanel({ accounts, facts, onLearned }: { accounts: PortalAccount[]; facts: BrokerFact[]; onLearned: () => Promise<void> }) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [now, setNow] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const stop = useRef(false);

  const names = useMemo(() => [...new Set(text.split(/[\n;]+/).map((n) => n.trim()).filter(Boolean))], [text]);

  const run = async () => {
    const wanted = new Map(names.map((n) => [brokerKey(n), n]));
    if (wanted.size === 0) return;
    stop.current = false;
    setRunning(true);
    setError(null);
    setSaved(null);
    const found = new Map<string, Row>([...wanted].map(([key, name]) => [key, { key, name, loads: [] }]));
    const keep = new Map<string, { invoiceKey: number; batchNo: number; accountId: number; label: string; sightings: Sighting[] }[]>();
    const publish = () => setRows([...found.values()].map((r) => ({ ...r, loads: [...r.loads] })));
    publish();
    try {
      for (const [index, account] of accounts.entries()) {
        if (stop.current || [...found.values()].every((r) => r.loads.length >= WANTED)) break;
        setNow(`${account.label} (${index + 1} of ${accounts.length})`);
        try {
          const billed = mergeCarrierBrokers(await fetchCarrierBrokers(account.id)).filter((b) => found.has(brokerKey(b.name)) && (found.get(brokerKey(b.name))!.loads.length < WANTED));
          for (const broker of billed) {
            if (stop.current) break;
            const row = found.get(brokerKey(broker.name))!;
            const { invoices } = await searchPortalInvoices({ accountId: account.id, debtorName: broker.name, lastYear: true });
            for (const invoice of splitInvoices(invoices, broker.name).paid) {
              if (row.loads.length >= WANTED) break;
              const shape = loadShape(invoice.poId);
              if (!shape) continue;
              row.loads.push(invoice.poId);
              const list = keep.get(row.key) ?? [];
              list.push({
                invoiceKey: invoice.invoiceKey,
                batchNo: Number(invoice.batchNo) || 0,
                accountId: account.id,
                label: account.label,
                sightings: [{ brokerKey: row.key, brokerName: row.name, kind: 'load_format', value: shape, example: invoice.poId.trim().toUpperCase() }],
              });
              keep.set(row.key, list);
            }
            publish();
          }
        } catch {
          // One client that cannot be searched does not end the run.
        }
      }
      // What was found is saved as sightings, then the formats that are common enough are confirmed.
      for (const [key, list] of keep) {
        // Where nearly all of a broker's loads of one shape start with the same digits, those digits are part of its format.
        const fine = new Set(refinedShapes(found.get(key)?.loads ?? []).map((s) => s.shape));
        for (const one of list) {
          const load = one.sightings[0]?.example ?? '';
          const refined = prefixShape(load);
          if (refined && fine.has(refined)) one.sightings.push({ ...one.sightings[0], value: refined });
        }
        for (const one of list) await recordSightings({ accountId: one.accountId, label: one.label, batchNo: one.batchNo }, [{ invoiceKey: one.invoiceKey, sightings: one.sightings }]);
      }
      let confirmed = 0;
      for (const row of found.values()) {
        const rejected = new Set(facts.filter((f) => f.kind === 'load_format' && f.brokerKey === row.key && f.status === 'rejected').map((f) => f.value));
        for (const s of [...trustedShapes(summariseLoads(row.loads)), ...refinedShapes(row.loads)]) {
          if (rejected.has(s.shape)) continue;
          await reviewFact({ brokerKey: row.key, brokerName: row.name, kind: 'load_format', value: s.shape }, 'confirmed');
          confirmed += 1;
        }
      }
      setSaved(`${confirmed} load format${confirmed === 1 ? '' : 's'} confirmed.`);
      await onLearned();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The run failed');
    }
    setNow(null);
    setRunning(false);
  };

  const known = useMemo(() => {
    const out = new Map<string, BrokerFact[]>();
    for (const f of facts) if (f.kind === 'load_format' && f.status === 'confirmed') out.set(f.brokerKey, [...(out.get(f.brokerKey) ?? []), f]);
    return [...out.values()].sort((a, b) => a[0].brokerName.localeCompare(b[0].brokerName));
  }, [facts]);

  return (
    <div className="space-y-4">
      <Section title="Load numbers per broker">
        <div className="space-y-3">
          <p className="text-sm text-muted">
            Type the brokers, one per line, exactly as the portal writes them (a division with its own name is its own broker). It goes through the
            clients, finds up to {WANTED} paid invoices for each broker, and learns what the load numbers look like. Formats seen on at least 3 invoices
            are confirmed. The Daily check then raises an error when a load number fits another broker&rsquo;s format and not the billed broker&rsquo;s.
          </p>
          <textarea
            value={text}
            disabled={running}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            placeholder={'RYDER INTEGRATED LOGISTICS,INC\nRYDER INTEGRATED LOGISTICS,INC (DBA Ryder Freight Management Group)'}
            className={inputClass}
            aria-label="Brokers"
          />
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn-primary px-4 py-2 text-sm" disabled={running || names.length === 0 || accounts.length === 0} onClick={() => void run()}>
              Find and learn load numbers
            </button>
            {running && (
              <button type="button" className="border border-border px-3 py-2 text-xs text-muted2 hover:border-red hover:text-red" onClick={() => (stop.current = true)}>
                Stop
              </button>
            )}
            {now && <span className="text-xs text-muted">Searching {now}</span>}
          </div>
          {error && <p role="alert" className="text-sm text-red">{error}</p>}
          {saved && <p className="text-sm text-green">{saved}</p>}
        </div>
      </Section>

      {rows.length > 0 && (
        <Section title="Found this run">
          <div className="space-y-2">
            {rows.map((r) => {
              const summary: ShapeCount[] = [...summariseLoads(r.loads), ...refinedShapes(r.loads)];
              return (
                <div key={r.key} className="rounded-lg border border-border px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-ink">{r.name}</span>
                    <span className="tabular-nums text-muted">{r.loads.length} paid invoices</span>
                  </div>
                  {summary.length === 0 ? (
                    <p className="text-muted">{running ? 'Looking…' : 'No paid invoices with a load number were found for this name.'}</p>
                  ) : (
                    summary.map((s) => (
                      <div key={s.shape} className="flex flex-wrap items-center gap-x-3 py-0.5">
                        <span className="font-mono text-ink">{s.example}</span>
                        <span className="text-muted">{describeShape(s.shape)}</span>
                        <span className="tabular-nums text-muted">{s.count}×</span>
                      </div>
                    ))
                  )}
                </div>
              );
            })}
          </div>
        </Section>
      )}

      <Section title={`Confirmed load formats (${known.length} brokers)`}>
        {known.length === 0 ? (
          <p className="text-sm text-muted">None yet.</p>
        ) : (
          <div className="space-y-1">
            {known.map((list) => (
              <div key={list[0].brokerKey} className="flex flex-wrap items-center gap-x-3 border-b border-border py-1 text-xs last:border-b-0">
                <span className="w-80 max-w-full truncate font-semibold text-ink" title={list[0].brokerName}>{list[0].brokerName}</span>
                {list.map((f) => (
                  <span key={f.value} className="flex items-center gap-1.5">
                    <span className="font-mono text-muted">{f.example ?? f.value}</span>
                    <Badge variant="ok">{describeShape(f.value)}</Badge>
                  </span>
                ))}
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}
