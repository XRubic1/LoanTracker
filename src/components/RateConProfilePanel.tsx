/** What rate confirmations look like, as learned so far: counts of wording, not AI. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Section } from '@/components/Section';
import type { RuleBook } from '@/lib/batchReading';
import type { Review } from '@/hooks/useBrokerKnowledge';
import type { BrokerFact } from '@/lib/brokerKnowledge';
import { brokerRows, type BrokerRow } from '@/lib/brokerRows';
import { EXTRACTION_SQL_FILE, loadExtractionSummary } from '@/lib/extractionDb';
import { percent, type ExtractionCounts, type ExtractionSummary } from '@/lib/extractionRate';
import { describeProfile, type RateConProfile, type UsualPhrase } from '@/lib/rateConProfile';
import { loadProfile, RATE_CON_PROFILE_SQL_FILE } from '@/lib/rateConProfileDb';

const action = 'border border-border bg-surface px-3 py-1.5 text-xs text-ink hover:border-accent disabled:opacity-50';
const pct = (share: number) => `${Math.round(share * 100)}%`;

function PhraseList({ title, items }: { title: string; items: UsualPhrase[] }) {
  return (
    <div>
      <h4 className="mb-1 text-[10px] font-medium uppercase tracking-widest text-label">{title}</h4>
      {items.length === 0 ? (
        <p className="text-xs text-muted">None yet.</p>
      ) : (
        <ul className="space-y-0.5 text-xs text-ink">
          {items.map((i) => (
            <li key={i.phrase} className="flex justify-between gap-3">
              <span>{i.phrase.replace(/:$/, '')}</span>
              <span className="tabular-nums text-muted">{pct(i.share)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A broker's main domain: the first approved one, or failing that the one seen most (marked as not approved yet). */
export function defaultDomain(row: BrokerRow | undefined): { domain: string; state: 'approved' | 'auto' | 'unapproved'; more: number } | null {
  if (!row) return null;
  const [first, ...rest] = row.trusted;
  if (first) {
    const auto = row.facts.some((f) => f.kind === 'domain' && f.value === first && f.status === 'confirmed' && f.auto === true);
    return { domain: first, state: auto ? 'auto' : 'approved', more: rest.length };
  }
  const likely = row.pending[0];
  return likely ? { domain: likely.value, state: 'unapproved', more: row.pending.length - 1 } : null;
}

export function RateConProfilePanel({
  facts = [],
  rules = {},
  review,
  busy: saving = false,
  onIgnoreEverywhere,
}: {
  facts?: BrokerFact[];
  rules?: RuleBook;
  /** Decide about a domain. Without it the panel only shows the default domains. */
  review?: Review;
  /** A decision is being saved. */
  busy?: boolean;
  /** Leave a domain out for every broker. */
  onIgnoreEverywhere?: (domain: string) => Promise<boolean>;
}) {
  const [profile, setProfile] = useState<RateConProfile | null>(null);
  const [extraction, setExtraction] = useState<ExtractionSummary | null>(null);
  const [extractionError, setExtractionError] = useState<string | null>(null);
  /** Brokers whose other waiting domains are shown. */
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  /** The choices for one domain: approve or reject one that waits, or reject one that was approved automatically. */
  const decisions = (fact: BrokerFact | undefined) => {
    if (!review || !fact) return null;
    const link = 'underline disabled:opacity-50';
    if (fact.status === 'candidate') {
      return (
        <span className="inline-flex items-center gap-2">
          <button type="button" disabled={saving} className={`${link} text-accent`} onClick={() => void review(fact, 'confirmed')}>
            Approve
          </button>
          <button type="button" disabled={saving} className={`${link} text-red`} onClick={() => void review(fact, 'rejected')}>
            Reject
          </button>
          {onIgnoreEverywhere && (
            <button
              type="button"
              disabled={saving}
              className={`${link} text-muted`}
              title="Leave this domain out for every broker, such as a payment service"
              onClick={() => void onIgnoreEverywhere(fact.value)}
            >
              Ignore everywhere
            </button>
          )}
        </span>
      );
    }
    if (fact.status === 'confirmed' && fact.auto) {
      return (
        <button type="button" disabled={saving} className={`${link} text-red`} title="Approved automatically: reject it if it is wrong" onClick={() => void review(fact, 'rejected')}>
          Reject
        </button>
      );
    }
    return null;
  };
  const rows = useMemo(() => new Map(brokerRows([], facts, rules).map((r) => [r.key, r])), [facts, rules]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError(null);
    // Asked together with the profile; if it is not set up yet the rest of the page still shows.
    const extra = loadExtractionSummary().then(
      (summary) => {
        setExtraction(summary);
        setExtractionError(null);
      },
      (err: unknown) => {
        setExtraction(null);
        setExtractionError(err instanceof Error ? err.message : 'Could not load the extraction rate');
      }
    );
    try {
      setProfile(await loadProfile());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the rate con profile');
    }
    await extra;
    setBusy(false);
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const summary = useMemo(() => (profile ? describeProfile(profile) : null), [profile]);
  const notSetUp = error?.includes(RATE_CON_PROFILE_SQL_FILE) ?? false;

  const download = () => {
    if (!profile || !summary) return;
    const body = {
      about:
        'Counts of headings and field labels per kind of page, learned from invoices. Statistics, not AI. No page text is kept, only phrases (field labels end with a colon) and counts.',
      exportedAt: new Date().toISOString(),
      summary: summary.sentences,
      profile,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'rate-con-profile.json';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Section title="What a rate con looks like">
      <div className="space-y-4">
        <p className="text-sm text-muted">
          This is counts of wording, not AI. Each invoice read adds the headings and field labels its pages showed, and a page is judged
          by comparing them with what was counted before. Nothing from the pages is kept except those phrases and totals.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={action} disabled={busy} onClick={() => void refresh()}>
            {busy ? 'Loading…' : 'Refresh'}
          </button>
          <button type="button" className={action} disabled={!profile || busy} onClick={download}>
            Download profile (JSON)
          </button>
        </div>

        {error && (
          <div role="alert" className="space-y-1 text-xs text-red">
            <p>{error}</p>
            {notSetUp && (
              <p className="text-muted">
                Run <span className="font-mono">supabase/migrations/{RATE_CON_PROFILE_SQL_FILE}</span> in the Supabase SQL editor, then press Refresh.
              </p>
            )}
          </div>
        )}

        {summary && profile && (
          <>
            <ul className="space-y-1 text-sm text-ink">
              {summary.sentences.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Rate cons learned from" value={summary.rateCons} />
              <Stat label="Rate con pages" value={summary.pages} />
              <Stat label="Scans with no text" value={pct(summary.scanShare)} />
              <Stat label="Brokers seen" value={summary.brokers.length} />
            </div>
            <ExtractionRate summary={extraction} error={extractionError} />
            <div className="grid gap-4 sm:grid-cols-3">
              <PhraseList title="Most common headings" items={summary.headings} />
              <PhraseList title="Most common fields" items={summary.fields} />
              <PhraseList title="Mostly on rate cons" items={summary.telltale} />
            </div>
            <div>
              <h4 className="mb-1 text-[10px] font-medium uppercase tracking-widest text-label">Layouts per broker</h4>
              {summary.brokers.length === 0 ? (
                <p className="text-xs text-muted">None yet.</p>
              ) : (
                <table className="w-full max-w-[760px] text-xs">
                  <thead>
                    <tr className="text-left text-muted">
                      <th className="py-1 font-normal">Broker</th>
                      <th className="py-1 font-normal">Default domain</th>
                      <th className="py-1 text-right font-normal" title="Rate cons read completely: amount, load number, pickup and delivery">Extracted</th>
                      <th className="py-1 text-right font-normal">Rate cons</th>
                      <th className="py-1 text-right font-normal">Layouts</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.brokers.map((b) => {
                      const row = rows.get(b.brokerKey);
                      const main = defaultDomain(row);
                      return (
                        <tr key={b.brokerKey} className="border-t border-border text-ink">
                          <td className="py-1">{row?.name ?? b.brokerKey}</td>
                          <td className="py-1">
                            {main && row ? (
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <span
                                    className={main.state === 'unapproved' ? 'text-yellow' : 'text-ink'}
                                    title={
                                      main.state === 'unapproved'
                                        ? 'Seen most often, but not approved yet'
                                        : main.state === 'auto'
                                          ? 'Approved automatically'
                                          : 'Approved'
                                    }
                                  >
                                    <span className="break-all font-mono">{main.domain}</span>
                                    {main.state === 'unapproved' && ' (not approved)'}
                                    {main.state === 'auto' && ' (auto)'}
                                  </span>
                                  {decisions(row.facts.find((f) => f.kind === 'domain' && f.value === main.domain))}
                                  {main.more > 0 &&
                                    (main.state === 'unapproved' ? (
                                      <button type="button" className="text-muted underline" onClick={() => toggle(b.brokerKey)}>
                                        {open.has(b.brokerKey) ? 'hide the others' : `+${main.more} more`}
                                      </button>
                                    ) : (
                                      <span className="text-muted">+{main.more} more</span>
                                    ))}
                                </div>
                                {main.state === 'unapproved' &&
                                  open.has(b.brokerKey) &&
                                  row.pending.slice(1).map((f) => (
                                    <div key={f.value} className="flex flex-wrap items-center gap-x-2 pl-3">
                                      <span className="break-all font-mono text-yellow">{f.value}</span>
                                      <span className="text-muted">seen on {f.invoices}</span>
                                      {decisions(f)}
                                    </div>
                                  ))}
                              </div>
                            ) : (
                              <span className="text-muted">none yet</span>
                            )}
                          </td>
                          <td className="py-1 text-right tabular-nums">{extractedCell(extraction?.byBroker[b.brokerKey])}</td>
                          <td className="py-1 text-right tabular-nums">{b.rateCons}</td>
                          <td className="py-1 text-right tabular-nums">{b.layouts}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}
      </div>
    </Section>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div>
      <div className="text-lg font-semibold tabular-nums text-ink">{value}</div>
      <div className="text-[10px] uppercase tracking-widest text-label">{label}</div>
    </div>
  );
}

/** "83% (10/12)" for one broker, or a dash when none of its invoices has been counted. */
function extractedCell(counts: ExtractionCounts | undefined) {
  if (!counts || counts.invoices === 0) return <span className="text-muted">–</span>;
  const rate = percent(counts.complete, counts.invoices) ?? 0;
  return (
    <span className={rate >= 80 ? "text-green" : rate >= 50 ? "text-yellow" : "text-red"} title={`${counts.complete} of ${counts.invoices} read completely`}>
      {rate}% <span className="text-muted">({counts.complete}/{counts.invoices})</span>
    </span>
  );
}

/** How often the reader got the amount, load number, pickup and delivery out of a rate confirmation. */
function ExtractionRate({ summary, error }: { summary: ExtractionSummary | null; error: string | null }) {
  const total = summary?.total;
  const fields: { label: string; count: number }[] = total
    ? [
        { label: "Readable text found", count: total.textFound },
        { label: "Rate (amount)", count: total.amount },
        { label: "Load number", count: total.load },
        { label: "Pickup", count: total.pickup },
        { label: "Delivery", count: total.delivery },
        { label: "Broker name", count: total.broker },
      ]
    : [];
  return (
    <div>
      <h4 className="mb-1 text-[10px] font-medium uppercase tracking-widest text-label">Extraction rate</h4>
      {error ? (
        <p className="text-xs text-muted">
          {error}
          {error.includes(EXTRACTION_SQL_FILE) && " Then press Refresh."}
        </p>
      ) : !total || total.invoices === 0 ? (
        <p className="text-xs text-muted">None yet. It fills in as batches are checked and Auto-learn runs read invoices.</p>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
            <Stat label="Read completely" value={`${percent(total.complete, total.invoices)}%`} />
            <p className="max-w-[420px] text-xs text-muted">
              {total.complete} of {total.invoices} invoices had the amount, load number, a pickup and a delivery all read. Scans with no text and
              rate cons the reader could not understand count against it. Invoices whose documents would not download are not counted.
            </p>
          </div>
          <ul className="grid max-w-[520px] gap-x-6 gap-y-0.5 text-xs text-ink sm:grid-cols-2">
            {fields.map((f) => (
              <li key={f.label} className="flex justify-between gap-3">
                <span>{f.label}</span>
                <span className="tabular-nums text-muted">
                  {percent(f.count, total.invoices)}% ({f.count}/{total.invoices})
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
