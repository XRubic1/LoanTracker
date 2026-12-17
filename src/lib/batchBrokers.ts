/**
 * What is saved about the brokers of one batch: read for those brokers only, and asked of FactorSoft again when
 * the saved credit record is missing or a day old. The age is the record's own, so one person's read serves everyone.
 */
import { brokerKey } from '@/lib/brokerSplit';
import type { FactorsoftBroker } from '@/lib/brokerFactorsoft';

const CREDIT_KEEP_MS = 24 * 60 * 60_000;

/** One record per broker. FactorSoft may hold several of a name: a No buy on any of them is never hidden. */
export function byBroker(records: FactorsoftBroker[]): Record<string, FactorsoftBroker> {
  const out: Record<string, FactorsoftBroker> = {};
  for (const r of records) if (!out[r.key]?.credit?.noBuy) out[r.key] = r;
  return out;
}

/** The names, one per broker, whose credit record has to be read from FactorSoft. */
export function creditDue(names: string[], records: Record<string, FactorsoftBroker>, now = Date.now()): string[] {
  const due = new Map<string, string>();
  for (const name of names) {
    const key = brokerKey(name);
    if (!key || due.has(key)) continue;
    const record = records[key];
    if (!record?.credit || !record.creditFetchedAt || now - new Date(record.creditFetchedAt).getTime() > CREDIT_KEEP_MS) due.set(key, name.trim());
  }
  return [...due.values()];
}
