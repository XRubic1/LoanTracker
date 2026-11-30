/** The team's taught rules, kept in Supabase (table rate_con_rules). */
import { getSupabase } from '@/lib/supabase';
import type { RuleBook } from '@/lib/batchReading';
import { brokerKey, parseRule, type Rule, type RuleField } from '@/lib/rateConRules';

const TABLE = 'rate_con_rules';

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  // The table is missing until its SQL has been run.
  if (error.code === '42P01' || error.code === 'PGRST205' || /rate_con_rules.*(not exist|schema cache)|schema cache.*rate_con_rules/i.test(error.message)) {
    return new Error('Teaching is not set up yet: run the SQL file 20261130120000_rate_con_rules.sql in Supabase.');
  }
  return new Error(error.message);
}

export async function loadRules(): Promise<RuleBook> {
  const { data, error } = await client().from(TABLE).select('broker_key, field, rule');
  if (error) throw explain(error);
  const book: RuleBook = {};
  for (const row of (data ?? []) as { broker_key: string; field: RuleField; rule: unknown }[]) {
    const rule = parseRule(row.rule);
    if (rule) (book[row.broker_key] ??= {})[row.field] = rule;
  }
  return book;
}

/** Teach (or re-teach) one field for a broker; everyone on the team gets it. */
export async function saveRule(brokerName: string, field: RuleField, rule: Rule): Promise<void> {
  const { error } = await client()
    .from(TABLE)
    .upsert(
      { broker_key: brokerKey(brokerName), broker_name: brokerName, field, rule },
      { onConflict: 'broker_key,field' }
    );
  if (error) throw explain(error);
}

export async function forgetRule(brokerName: string, field: RuleField): Promise<void> {
  const { error } = await client().from(TABLE).delete().eq('broker_key', brokerKey(brokerName)).eq('field', field);
  if (error) throw explain(error);
}
