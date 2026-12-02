/**
 * Saved portal logins, shared by the functions that read client figures from the portal:
 * decrypting a stored password and working out which teams a signed-in person may use.
 */
import type { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';

export type Admin = ReturnType<typeof createClient>;

export type AccountRow = {
  id: number;
  owner_id: string;
  label: string;
  portal_url: string;
  username: string;
  password_enc: string;
  client_id: number | null;
};

async function cryptoKey(): Promise<CryptoKey> {
  const secret = Deno.env.get('PORTAL_CRED_KEY');
  if (!secret || secret.length < 16) {
    throw new Error('PORTAL_CRED_KEY is not set. Add it as a Supabase function secret (16+ characters).');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return await crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['decrypt']);
}

const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export async function decryptPassword(stored: string): Promise<string> {
  const [iv, cipher] = stored.split('.');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, await cryptoKey(), fromB64(cipher));
  return new TextDecoder().decode(plain);
}

export interface Caller {
  userId: string;
  email: string;
  /** Every team under the super admin; their client logins are shared. */
  sharedOwnerIds: string[];
}

async function allTeamOwnerIds(admin: Admin, ownerId: string): Promise<string[]> {
  const { data } = await admin.from('companies').select('owner_id').not('owner_id', 'is', null);
  const ids = new Set<string>([ownerId]);
  for (const row of (data as { owner_id: string | null }[] | null) ?? []) {
    if (row.owner_id) ids.add(row.owner_id);
  }
  return [...ids];
}

export async function resolveCaller(req: Request, admin: Admin): Promise<Caller | null> {
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!jwt) return null;
  const { data } = await admin.auth.getUser(jwt);
  if (!data.user) return null;
  const { data: membership } = await admin
    .from('team_members')
    .select('owner_id')
    .eq('member_id', data.user.id)
    .limit(1)
    .maybeSingle();
  const ownerId = (membership?.owner_id as string | undefined) ?? data.user.id;
  return {
    userId: data.user.id,
    email: data.user.email ?? '',
    sharedOwnerIds: await allTeamOwnerIds(admin, ownerId),
  };
}
