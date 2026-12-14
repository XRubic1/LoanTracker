import { useState } from 'react';
import { Section } from '@/components/Section';
import { dayLabel } from '@/lib/aaaDues';
import { fmt } from '@/lib/utils';
import type { AaaPayment } from '@/types';

const toIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const shiftDay = (iso: string, by: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  return toIso(new Date(y, m - 1, d + by));
};

const navClass = 'rounded-md border border-border px-2.5 py-1 text-xs text-muted2 hover:border-accent hover:text-accent';

/** Mega Fuel deducted on one day, with a tick for each one the funds were sent for. */
export function AaaFuelDaySection({
  payments,
  onSetFundsSent,
}: {
  payments: AaaPayment[];
  onSetFundsSent: (id: number, sent: boolean) => Promise<void>;
}) {
  const today = toIso(new Date());
  const [day, setDay] = useState(today);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rows = payments
    .filter((p) => p.payee === 'AAA Mega Fuel' && p.paymentDate === day)
    .sort((a, b) => a.client.localeCompare(b.client) || a.id - b.id);
  const total = rows.reduce((n, p) => n + p.amount, 0);
  const toSend = rows.filter((p) => !p.fundsSentAt).reduce((n, p) => n + p.amount, 0);

  const tick = async (id: number, sent: boolean) => {
    setBusyId(id);
    setError(null);
    try {
      await onSetFundsSent(id, sent);
    } catch (err) {
      setError(err instanceof Error ? err.message : String((err as { message?: string }).message ?? err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Section title="Fuel deducted by day" count={rows.length}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button type="button" className={navClass} onClick={() => setDay(shiftDay(day, -1))} aria-label="Previous day">‹</button>
        <input
          type="date"
          value={day}
          onChange={(e) => e.target.value && setDay(e.target.value)}
          className="rounded-md border border-border bg-surface px-2 py-1 text-xs text-ink"
        />
        <button type="button" className={navClass} onClick={() => setDay(shiftDay(day, 1))} aria-label="Next day">›</button>
        {day !== today && (
          <button type="button" className={navClass} onClick={() => setDay(today)}>Today</button>
        )}
        <span className="text-xs text-muted2">{dayLabel(day)}</span>
      </div>

      <div className="mb-3 grid grid-cols-2 gap-3">
        <div>
          <div className="text-[10px] uppercase tracking-[0.05em] text-label">Deducted</div>
          <div className="text-xl font-semibold text-ink">{fmt(total)}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-[0.05em] text-label">Still to send</div>
          <div className={`text-xl font-semibold ${toSend > 0 ? 'text-yellow' : 'text-green'}`}>{fmt(toSend)}</div>
        </div>
      </div>

      {error && <p className="mb-2 text-xs text-red" role="alert">{error}</p>}

      {rows.length === 0 ? (
        <p className="py-3 text-center text-[13px] text-muted">No fuel deducted on this day</p>
      ) : (
        <ul>
          {rows.map((p) => (
            <li key={p.id} className="border-t border-divider">
              <label className="flex cursor-pointer items-center gap-3 py-2.5">
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0"
                  checked={Boolean(p.fundsSentAt)}
                  disabled={busyId === p.id}
                  onChange={(e) => void tick(p.id, e.target.checked)}
                />
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{p.client}</span>
                <span className={`text-[11px] ${p.fundsSentAt ? 'text-green' : 'text-muted'}`}>
                  {p.fundsSentAt ? 'Funds sent' : 'Not sent'}
                </span>
                <span className="w-24 text-right text-[13px] font-semibold tabular-nums text-ink">{fmt(p.amount)}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
