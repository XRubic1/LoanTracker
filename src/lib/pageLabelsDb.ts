/** Pages people labelled, kept in Supabase (see migration 20261202160000_page_label_examples.sql). */
import { getSupabase } from '@/lib/supabase';
import { examplePhrases, phrasesKey, type LabelExample, type PageLabel } from '@/lib/pageLabels';
import { brokerKey } from '@/lib/rateConRules';

const TABLE = 'page_label_examples';
const SQL_FILE = '20261202160000_page_label_examples.sql';

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  if (error.code === '42P01' || error.code === 'PGRST205' || /page_label_examples.*(not exist|schema cache)|schema cache.*page_label_examples/i.test(error.message)) {
    return new Error(`Page labels are not set up yet: run the SQL file ${SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

export async function loadLabelExamples(): Promise<LabelExample[]> {
  const { data, error } = await client().from(TABLE).select('id, broker_key, label, phrases');
  if (error) throw explain(error);
  return ((data ?? []) as { id: number; broker_key: string; label: PageLabel; phrases: string[] }[]).map((r) => ({
    id: r.id,
    brokerKey: r.broker_key,
    label: r.label,
    phrases: r.phrases,
  }));
}

/** Teach that a page with these lines is this label, for this broker. Returns false when the page has nothing to learn from. */
export async function saveLabelExample(brokerName: string, label: PageLabel, lines: string[]): Promise<boolean> {
  const phrases = examplePhrases(lines);
  if (phrases.length === 0) return false;
  const { error } = await client()
    .from(TABLE)
    .upsert({ broker_key: brokerKey(brokerName), label, phrases, phrases_key: phrasesKey(phrases) }, { onConflict: 'broker_key,phrases_key' });
  if (error) throw explain(error);
  return true;
}

export async function removeLabelExample(id: number): Promise<void> {
  const { error } = await client().from(TABLE).delete().eq('id', id);
  if (error) throw explain(error);
}
