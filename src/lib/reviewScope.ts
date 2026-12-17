/** Whose clients Review batches loads: your own team's, one other team's, or everyone's. */
import { getSupabase } from '@/lib/supabase';
import type { PortalAccount } from '@/lib/portalUpload';

/** 'mine', 'all', or another team's owner id. */
export type ReviewScope = string;

type Login = Pick<PortalAccount, 'client_id' | 'can_edit' | 'team_id' | 'team'>;

/** The server names each login's team. Without that, your own are the ones whose client you can see as yours. */
export function isMine(a: Login, myTeam: string, myClients: Set<number>): boolean {
  if (a.team_id) return a.team_id === myTeam;
  return a.client_id != null ? myClients.has(a.client_id) : a.can_edit;
}

export function inScope(a: Login, scope: ReviewScope, myTeam: string, myClients: Set<number>): boolean {
  if (scope === 'all') return true;
  return scope === 'mine' ? isMine(a, myTeam, myClients) : a.team_id === scope;
}

/** The other teams that have a portal login, by name. */
export function otherTeams(accounts: Login[], myTeam: string): [id: string, name: string][] {
  const found = new Map<string, string>();
  for (const a of accounts) if (a.team_id && a.team_id !== myTeam) found.set(a.team_id, a.team || 'Unnamed team');
  return [...found].sort((a, b) => a[1].localeCompare(b[1]));
}

/** The ids of the clients on your team's Clients tab. */
export async function loadMyClientIds(myTeam: string): Promise<Set<number>> {
  const supabase = getSupabase();
  if (!supabase) return new Set();
  const { data, error } = await supabase.from('clients').select('id').eq('owner_id', myTeam);
  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((c) => Number(c.id)));
}
