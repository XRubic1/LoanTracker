/** For one broker: which of the fields that matter the reader did not get, and from which invoices. */
import { FIELDS, judged, missingRows, type ExtractionRecord } from '@/lib/extractionRate';

const SHOWN = 8;

export function BrokerMisses({ rows }: { rows: ExtractionRecord[] }) {
  const fields = FIELDS.filter((f) => !f.minor);
  const lines = fields.map((f) => {
    const of = judged(rows, f.key);
    const missing = missingRows(rows, f.key);
    return { key: f.key, label: f.label, total: of.length, missing };
  });
  const bad = lines.filter((l) => l.missing.length > 0);
  const undetailed = rows.filter((r) => !r.detailed).length;
  return (
    <div className="space-y-1.5 py-2 pl-3 text-xs">
      {bad.length === 0 ? (
        <p className="text-green">Every field that matters was read on all {rows.length} rate cons.</p>
      ) : (
        <ul className="space-y-1">
          {bad.map((l) => (
            <li key={l.key} className="flex flex-wrap gap-x-2">
              <span className="w-[170px] shrink-0 text-ink">{l.label}</span>
              <span className="tabular-nums text-red">
                missing on {l.missing.length} of {l.total}
              </span>
              <span className="text-muted">
                {l.missing
                  .slice(0, SHOWN)
                  .map((r) => `#${r.invoiceNo || r.invoiceKey}`)
                  .join(', ')}
                {l.missing.length > SHOWN && ` and ${l.missing.length - SHOWN} more`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {undetailed > 0 && (
        <p className="text-muted">
          {undetailed} of these were read before carrier and domain were recorded. Press “Re-run extraction” above to fill them in.
        </p>
      )}
      <p className="text-muted">Dates, times and reference numbers are not counted.</p>
    </div>
  );
}
