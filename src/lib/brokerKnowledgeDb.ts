/** The learned broker knowledge, kept in Supabase (see migration 20261201120000_broker_knowledge.sql). */
import { getSupabase } from '@/lib/supabase';
import type { BrokerFact, FactKind, FactStatus, Sighting } from '@/lib/brokerKnowledge';
import type { BatchJob, LearnedInvoice } from '@/lib/brokerLearn';
import type { AutoApproval } from '@/lib/learningTypes';

const SQL_FILE = '20261201120000_broker_knowledge.sql';
const AUTO_SQL_FILE = '20261202110000_broker_facts_auto.sql';
/** Supabase answers at most this many rows at a time. */
const PAGE = 1000;
const CHUNK = 500;

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  // The tables are missing until their SQL has been run.
  if (error.code === '42P01' || error.code === 'PGRST205' || /broker_\w+.*(not exist|schema cache)|schema cache.*broker_/i.test(error.message)) {
    return new Error(`Broker learning is not set up yet: run the SQL file ${SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

interface FactRow {
  broker_key: string;
  broker_name: string;
  kind: FactKind;
  value: string;
  status: FactStatus;
  invoices: number;
  batches: number;
  example: string | null;
  reviewed_by: string | null;
  auto_confirmed?: boolean | null;
}

const FACT_COLUMNS = 'broker_key, broker_name, kind, value, status, invoices, batches, example, reviewed_by';

export async function loadFacts(): Promise<BrokerFact[]> {
  const rows: FactRow[] = [];
  // Until the SQL file for automatic approval has been run the column is missing: load without it.
  let withAuto = true;
  for (let from = 0; ; from += PAGE) {
    const query = () =>
      client()
        .from('broker_knowledge')
        .select((withAuto ? `${FACT_COLUMNS}, auto_confirmed` : FACT_COLUMNS) as '*')
        .order('id')
        .range(from, from + PAGE - 1);
    let { data, error } = await query();
    if (error && withAuto && /auto_confirmed/.test(error.message)) {
      withAuto = false;
      ({ data, error } = await query());
    }
    if (error) throw explain(error);
    rows.push(...((data ?? []) as unknown as FactRow[]));
    if ((data?.length ?? 0) < PAGE) break;
  }
  return rows.map((r) => ({
    brokerKey: r.broker_key,
    brokerName: r.broker_name,
    kind: r.kind,
    value: r.value,
    status: r.status,
    invoices: Number(r.invoices),
    batches: Number(r.batches),
    example: r.example,
    reviewedBy: r.reviewed_by,
    auto: r.auto_confirmed === true,
  }));
}

const inChunks = <T,>(rows: T[]) => Array.from({ length: Math.ceil(rows.length / CHUNK) }, (_, i) => rows.slice(i * CHUNK, (i + 1) * CHUNK));
const factRow = (f: Pick<BrokerFact, 'brokerKey' | 'brokerName' | 'kind' | 'value'>) => ({
  broker_key: f.brokerKey,
  broker_name: f.brokerName,
  kind: f.kind,
  value: f.value,
});

/** Add facts not yet known, as candidates. Ones already there are left exactly as they are. */
async function addFacts(facts: Pick<BrokerFact, 'brokerKey' | 'brokerName' | 'kind' | 'value'>[]) {
  const unique = new Map(facts.map((f) => [JSON.stringify([f.brokerKey, f.kind, f.value]), factRow(f)]));
  for (const rows of inChunks([...unique.values()])) {
    const { error } = await client()
      .from('broker_facts')
      .upsert(rows, { onConflict: 'broker_key,kind,value', ignoreDuplicates: true });
    if (error) throw explain(error);
  }
}

/** Save what a batch's invoices showed. Reading the same invoice again adds nothing. */
export async function recordSightings(job: BatchJob, invoices: LearnedInvoice[]): Promise<void> {
  const seen: (Sighting & { invoiceKey: number })[] = invoices.flatMap((i) => i.sightings.map((s) => ({ ...s, invoiceKey: i.invoiceKey })));
  if (seen.length === 0) return;
  await addFacts(seen);
  const unique = new Map(
    seen.map((s) => [
      JSON.stringify([s.brokerKey, s.kind, s.value, s.invoiceKey]),
      {
        broker_key: s.brokerKey,
        kind: s.kind,
        value: s.value,
        example: s.example,
        account_id: job.accountId,
        batch_no: job.batchNo,
        invoice_key: s.invoiceKey,
      },
    ])
  );
  for (const rows of inChunks([...unique.values()])) {
    const { error } = await client()
      .from('broker_sightings')
      .upsert(rows, { onConflict: 'broker_key,kind,value,account_id,invoice_key', ignoreDuplicates: true });
    if (error) throw explain(error);
  }
}

/** A person's decision about one domain or format; one not seen before is added first. */
export async function reviewFact(fact: Pick<BrokerFact, 'brokerKey' | 'brokerName' | 'kind' | 'value'>, status: FactStatus): Promise<string> {
  await addFacts([fact]);
  const save = (changes: Record<string, unknown>) =>
    client()
      .from('broker_facts')
      .update(changes)
      .eq('broker_key', fact.brokerKey)
      .eq('kind', fact.kind)
      .eq('value', fact.value)
      .select('reviewed_by');
  // A person's decision is never automatic: the database clears the marker whenever the status changes, and
  // it is sent explicitly as well. Before the SQL file for it has been run the column does not exist.
  let { data, error } = await save({ status, auto_confirmed: false });
  if (error && /auto_confirmed/.test(error.message)) ({ data, error } = await save({ status }));
  if (error) throw explain(error);
  if (!data?.length) throw new Error('The decision was not saved.');
  return (data[0] as { reviewed_by: string | null }).reviewed_by ?? '';
}

/** Confirm load formats by the automatic rule. Only a format still waiting for a decision is touched. */
export async function autoConfirmLoadFormats(items: { brokerKey: string; value: string }[]): Promise<number> {
  let saved = 0;
  for (const item of items) {
    const save = (changes: Record<string, unknown>) =>
      client().from('broker_facts').update(changes).eq('broker_key', item.brokerKey).eq('kind', 'load_format').eq('value', item.value).eq('status', 'candidate').select('id');
    let { data, error } = await save({ status: 'confirmed', auto_confirmed: true });
    if (error && /auto_confirmed/.test(error.message)) ({ data, error } = await save({ status: 'confirmed' }));
    if (error) throw explain(error);
    saved += data?.length ?? 0;
  }
  return saved;
}

/** Batches already learned from, as "account:batch". */
export async function loadLearnedBatches(): Promise<Set<string>> {
  const learned = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client()
      .from('broker_learned_batches')
      .select('account_id, batch_no')
      .order('account_id')
      .order('batch_no')
      .range(from, from + PAGE - 1);
    if (error) throw explain(error);
    for (const row of (data ?? []) as { account_id: number; batch_no: number }[]) learned.add(`${row.account_id}:${row.batch_no}`);
    if ((data?.length ?? 0) < PAGE) return learned;
  }
}

export async function markBatchLearned(job: BatchJob, totals: { invoices: number; read: number }): Promise<void> {
  const { error } = await client()
    .from('broker_learned_batches')
    .upsert(
      { account_id: job.accountId, batch_no: job.batchNo, invoices: totals.invoices, invoices_read: totals.read },
      { onConflict: 'account_id,batch_no' }
    );
  if (error) throw explain(error);
}

/**
 * Confirm domains by the automatic rule (see autoConfirm.ts). Only a fact that is still an unreviewed candidate
 * is touched, so a person's decision made in the meantime is never overwritten. Resolves to the ones saved.
 */
export async function applyAutoApprovals(approvals: AutoApproval[]): Promise<AutoApproval[]> {
  if (approvals.length === 0) return [];
  await addFacts(approvals.map((a) => ({ brokerKey: a.brokerKey, brokerName: a.brokerName, kind: 'domain' as const, value: a.domain })));
  const saved: AutoApproval[] = [];
  let failure: Error | null = null;
  for (const approval of approvals) {
    const { data, error } = await client()
      .from('broker_facts')
      .update({ status: 'confirmed', auto_confirmed: true })
      .eq('broker_key', approval.brokerKey)
      .eq('kind', 'domain')
      .eq('value', approval.domain)
      .eq('status', 'candidate')
      .select('id');
    if (error) {
      failure ??= /auto_confirmed/.test(error.message)
        ? new Error(`Automatic approval is not set up yet: run the SQL file ${AUTO_SQL_FILE} in Supabase.`)
        : explain(error);
      continue;
    }
    if (data?.length) saved.push(approval);
  }
  if (failure && saved.length === 0) throw failure;
  return saved;
}
