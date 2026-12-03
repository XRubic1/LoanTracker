/** The rules a learning run taught by itself, from the portal's own load numbers and amounts. */
import { FIELD_NAMES } from '@/lib/rateConRules';
import type { TaughtRule } from '@/lib/autoTeach';

export function AutoTaughtList({ items }: { items: TaughtRule[] }) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-1 border-t border-border px-4 py-3 text-xs">
      <div className="text-[10px] font-medium uppercase tracking-widest text-label">Taught automatically ({items.length})</div>
      <p className="text-muted">
        Where the portal’s own figure sat on the rate cons showed where each broker puts it. Forget a rule on the Teach screen if it is wrong.
      </p>
      <ul className="space-y-0.5 text-ink">
        {items.map((t) => (
          <li key={`${t.brokerName}:${t.field}`}>
            {t.brokerName}: <span className="text-muted">{FIELD_NAMES[t.field]} is next to</span> “{t.rule.label?.replace(/:$/, '')}”{' '}
            <span className="text-muted">({t.invoices} invoices agreed)</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
