/** The team's broker logos, kept in Supabase (see migration 20261201190000_broker_logos_and_list.sql). */
import { getSupabase } from '@/lib/supabase';
import type { BrokerLogo, LogoBox } from '@/lib/logoMatch';
import { brokerKey } from '@/lib/rateConRules';

const TABLE = 'broker_logos';
const SQL_FILE = '20261201190000_broker_logos_and_list.sql';

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  return supabase;
}

function explain(error: { code?: string; message: string }): Error {
  // The table is missing until its SQL has been run.
  if (error.code === '42P01' || error.code === 'PGRST205' || /broker_logos.*(not exist|schema cache)|schema cache.*broker_logos/i.test(error.message)) {
    return new Error(`Logo recognition is not set up yet: run the SQL file ${SQL_FILE} in Supabase.`);
  }
  return new Error(error.message);
}

interface Row extends LogoBox {
  id: number;
  broker_key: string;
  broker_name: string;
  signature: string;
  image: string;
}

export async function loadLogos(): Promise<BrokerLogo[]> {
  const { data, error } = await client().from(TABLE).select('id, broker_key, broker_name, x, y, w, h, signature, image');
  if (error) throw explain(error);
  return ((data ?? []) as Row[]).map((r) => ({
    id: r.id,
    brokerKey: r.broker_key,
    brokerName: r.broker_name,
    box: { x: r.x, y: r.y, w: r.w, h: r.h },
    signature: r.signature,
    image: r.image,
  }));
}

export async function saveLogo(brokerName: string, logo: { box: LogoBox; signature: string; image: string }): Promise<void> {
  const { error } = await client()
    .from(TABLE)
    .upsert(
      {
        broker_key: brokerKey(brokerName),
        broker_name: brokerName,
        ...logo.box,
        signature: logo.signature,
        image: logo.image,
      },
      { onConflict: 'broker_key,signature' }
    );
  if (error) throw explain(error);
}

export async function removeLogo(id: number): Promise<void> {
  const { error } = await client().from(TABLE).delete().eq('id', id);
  if (error) throw explain(error);
}
