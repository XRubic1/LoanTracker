import { useSyncExternalStore } from 'react';
import { getSupabase } from '@/lib/supabase';

/** What the team marked for each broker (by invoice key): "none", "web" or a service name. Read once, shared by every screen. */
let marked: Record<string, string> = {};
let started = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

async function read() {
  const { data, error } = await getSupabase()!.from('broker_portfolio').select('broker_key, web_service').not('web_service', 'is', null);
  // Before the column exists, or without access: nothing is marked, never an error on the screen.
  if (error) return;
  marked = Object.fromEntries((data ?? []).map((r) => [String(r.broker_key), String(r.web_service)]));
  emit();
}

/** Saves one broker's status (null goes back to the FactorSoft notes) and tells every screen. */
export async function saveWebService(brokerKey: string, brokerName: string, value: string | null): Promise<void> {
  const { error } = await getSupabase()!.from('broker_portfolio').upsert({ broker_key: brokerKey, broker_name: brokerName, web_service: value }, { onConflict: 'broker_key' });
  if (error) throw new Error(error.message);
  const next = { ...marked };
  if (value) next[brokerKey] = value;
  else delete next[brokerKey];
  marked = next;
  emit();
}

export function useWebServices(): Record<string, string> {
  if (!started && getSupabase()) {
    started = true;
    void read();
  }
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => marked
  );
}
