import type {
  Loan,
  LoanInstallmentPayment,
  Reserve,
  LoanRow,
  ReserveRow,
  TeamMember,
  LoanProviderType,
  Client,
  ClientRow,
  ClientInsurance,
  ClientInsuranceRow,
  ClientInsuranceCancellationAudit,
  ClientInsuranceCancellationAuditRow,
  InsuranceVerification,
  InsuranceVerificationRow,
  AaaPayment,
  AaaPaymentRow,
  AaaDue,
  AaaDueRow,
  AaaDeduction,
  AaaPayee,
  WorksheetEntry,
  WorksheetEntryRow,
  OwnerCompanyGroup,
  OwnerCompanyGroupMember,
  Company,
  CompanyAdminRow,
  CompanyClientLink,
  CompanyInvite,
  CompanyStatus,
  CompanyContext,
  PlatformAdmin,
  BrokerSnapshotSyncRun,
  BrokerSnapshotSyncRunRow,
  BrokerSnapshotApiLog,
  BrokerSnapshotApiLogRow,
  BrokerSnapshotCancellationSuggestion,
  BrokerSnapshotCancellationSuggestionRow,
} from '@/types';
import { AAA_PAYEES, CLIENT_EXPENSE_OPTIONS, type ClientExpenseType, type PageId } from '@/types';
import { normalizeClientEmail } from '@/lib/clientEmails';
import { normalizeAllowedPages } from '@/lib/tabPermissions';
import { getSupabase } from './supabase';
import { isProtectedPlatformAdmin } from '@/lib/platformAdmin';

/** True when status indicates cancellation and we have an expiration/cancellation date. */
function isCancellationWithDate(status: string, expirationDate: string | null): boolean {
  const s = (status ?? '').trim().toLowerCase();
  if (!s.includes('cancellation')) return false;
  return !!(expirationDate && expirationDate.trim());
}

function clientInsuranceFromRow(row: ClientInsuranceRow | null): ClientInsurance | null {
  if (!row) return null;
  return {
    id: row.id,
    owner_id: row.owner_id ?? undefined,
    client: row.client,
    mc: row.mc,
    dot: row.dot?.trim() ?? '',
    status: row.status ?? 'OK',
    expiration_date: row.expiration_date ?? null,
    last_cancellation_date: row.last_cancellation_date ?? null,
  };
}

function clientInsuranceToRow(
  record: ClientInsurance,
  ownerId?: string | null
): Omit<ClientInsuranceRow, 'id'> {
  return {
    owner_id: ownerId ?? record.owner_id ?? null,
    client: record.client,
    mc: record.mc,
    dot: record.dot?.trim() ?? '',
    status: record.status ?? 'OK',
    expiration_date: record.expiration_date ?? null,
    last_cancellation_date: isCancellationWithDate(record.status ?? '', record.expiration_date ?? null)
      ? record.expiration_date
      : record.last_cancellation_date ?? null,
  };
}

// --- Clients (master registry) ---

function parseClientExpense(value: string | null | undefined): ClientExpenseType | null {
  if (!value?.trim()) return null;
  const v = value.trim();
  return (CLIENT_EXPENSE_OPTIONS as readonly string[]).includes(v) ? (v as ClientExpenseType) : null;
}

function clientFromRow(row: ClientRow | null): Client | null {
  if (!row) return null;
  const verificationAlways = Boolean(row.verification_always ?? false);
  return {
    id: row.id,
    owner_id: row.owner_id ?? undefined,
    name: row.name,
    expenses: parseClientExpense(row.expenses),
    ach_expense: row.ach_expense == null ? null : Number(row.ach_expense),
    wire_expense: row.wire_expense == null ? null : Number(row.wire_expense),
    email: normalizeClientEmail(row.email),
    warning_note: row.warning_note ?? null,
    is_new_client: Boolean(row.is_new_client ?? false) || verificationAlways,
    started_date: row.started_date ?? null,
    new_client_reviewed: Boolean(row.new_client_reviewed ?? false) || verificationAlways,
    verification_days: Number(row.verification_days ?? 30),
    verification_always: verificationAlways,
  };
}

function clientToRow(record: Client, ownerId?: string | null): Omit<ClientRow, 'id'> {
  const verificationAlways = Boolean(record.verification_always ?? false);
  const isNewClient = Boolean(record.is_new_client ?? false) || verificationAlways;
  return {
    owner_id: ownerId ?? record.owner_id ?? null,
    name: record.name.trim(),
    expenses: record.expenses ?? null,
    ach_expense: record.ach_expense ?? null,
    wire_expense: record.wire_expense ?? null,
    email: normalizeClientEmail(record.email),
    warning_note: record.warning_note?.trim() || null,
    is_new_client: isNewClient,
    started_date: isNewClient && record.started_date?.trim() ? record.started_date.trim() : null,
    verification_always: isNewClient ? verificationAlways : false,
    new_client_reviewed: isNewClient
      ? Boolean(record.new_client_reviewed || verificationAlways)
      : false,
    verification_days: isNewClient
      ? Math.max(1, Math.round(record.verification_days ?? 30))
      : 30,
  };
}

export async function fetchClients(): Promise<Client[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.from('clients').select('*').order('name', { ascending: true });
  if (error) throw error;
  return (data as ClientRow[] || []).map((row) => clientFromRow(row)!);
}

/** Global client registry for worksheet search, warnings, and expenses (all provisioned teams). */
export async function fetchWorksheetClientRegistry(): Promise<Client[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.rpc('fetch_worksheet_client_registry');
  if (error) throw error;
  return (data as ClientRow[] || []).map((row) => clientFromRow(row)!);
}

/** Server-side worksheet client search (all teams). */
export async function searchWorksheetClients(query: string, limit = 20): Promise<Client[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.rpc('search_worksheet_clients', {
    p_query: query.trim(),
    p_limit: limit,
  });
  if (error) throw error;
  return (data as ClientRow[] || []).map((row) => clientFromRow(row)!);
}

export async function insertClient(payload: Omit<Client, 'id'>, ownerId?: string | null): Promise<Client> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = clientToRow({ ...payload, id: 0 }, ownerId);
  const { data, error } = await supabase.from('clients').insert(row).select('*').single();
  if (error) throw new Error(error.message);
  return clientFromRow(data as ClientRow)!;
}

export async function updateClient(id: number, record: Client): Promise<Client> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = clientToRow(record, record.owner_id ?? null);
  const { data, error } = await supabase.from('clients').update(row).eq('id', id).select('*').single();
  if (error) throw new Error(error.message);
  return clientFromRow(data as ClientRow)!;
}

export async function deleteClientById(id: number): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase.from('clients').delete().eq('id', id);
  if (error) throw error;
}

// --- Worksheet entries ---

function worksheetEntryFromRow(row: WorksheetEntryRow | null): WorksheetEntry | null {
  if (!row) return null;
  return {
    id: row.id,
    owner_id: row.owner_id,
    created_by: row.created_by,
    work_date: row.work_date,
    client_id: row.client_id ?? null,
    client_name: row.client_name?.trim() || null,
    invoice_count: row.invoice_count ?? 0,
    group_work: Boolean(row.group_work),
    verified: Boolean(row.verified),
    note: row.note ?? null,
    created_at: row.created_at ?? null,
  };
}

function worksheetEntryToRow(
  entry: Pick<
    WorksheetEntry,
    'work_date' | 'client_id' | 'client_name' | 'invoice_count' | 'group_work' | 'verified' | 'note'
  >,
  ownerId: string,
  createdBy: string
): Omit<WorksheetEntryRow, 'id'> {
  return {
    owner_id: ownerId,
    created_by: createdBy,
    work_date: entry.work_date,
    client_id: entry.client_id ?? null,
    client_name: entry.client_id == null ? entry.client_name?.trim() || null : null,
    invoice_count: Math.max(0, Math.round(entry.invoice_count ?? 0)),
    group_work: entry.group_work ?? false,
    verified: entry.verified ?? false,
    note: entry.note?.trim() || null,
  };
}

/** Fetches worksheet entries visible to current user (RLS-scoped). */
export async function fetchWorksheetEntries(): Promise<WorksheetEntry[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('worksheet_entries')
    .select('*')
    .order('work_date', { ascending: false })
    .order('id', { ascending: false });
  if (error) throw error;
  return (data as WorksheetEntryRow[] || []).map((row) => worksheetEntryFromRow(row)!);
}

export async function insertWorksheetEntry(
  payload: Omit<WorksheetEntry, 'id' | 'owner_id' | 'created_by'>,
  ownerId: string,
  createdBy: string
): Promise<WorksheetEntry> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = worksheetEntryToRow(payload, ownerId, createdBy);
  const { data, error } = await supabase.from('worksheet_entries').insert(row).select('*').single();
  if (error) throw error;
  return worksheetEntryFromRow(data as WorksheetEntryRow)!;
}

export async function updateWorksheetEntry(id: number, entry: WorksheetEntry): Promise<WorksheetEntry> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = {
    work_date: entry.work_date,
    client_id: entry.client_id ?? null,
    client_name: entry.client_id == null ? entry.client_name?.trim() || null : null,
    invoice_count: Math.max(0, Math.round(entry.invoice_count ?? 0)),
    group_work: entry.group_work ?? false,
    verified: entry.verified ?? false,
    note: entry.note?.trim() || null,
  };
  const { data, error } = await supabase.from('worksheet_entries').update(row).eq('id', id).select('*').single();
  if (error) throw error;
  return worksheetEntryFromRow(data as WorksheetEntryRow)!;
}

export async function deleteWorksheetEntryById(id: number): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase.from('worksheet_entries').delete().eq('id', id);
  if (error) throw error;
}

/** Delete worksheet batches in a work_date range (RLS-scoped to tenant). */
export async function deleteWorksheetEntriesInRange(
  dateFrom: string,
  dateTo: string,
  createdBy?: string
): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  let query = supabase
    .from('worksheet_entries')
    .delete()
    .gte('work_date', dateFrom)
    .lte('work_date', dateTo);
  if (createdBy) {
    query = query.eq('created_by', createdBy);
  }
  const { error } = await query;
  if (error) throw error;
}

// --- Company groups (platform admin) ---

export async function fetchCompanyGroups(): Promise<OwnerCompanyGroup[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data: groups, error } = await supabase
    .from('owner_company_groups')
    .select('*')
    .order('name', { ascending: true });
  if (error) throw error;
  const { data: members, error: memErr } = await supabase.from('owner_company_group_members').select('*');
  if (memErr) throw memErr;
  const memberList = (members ?? []) as OwnerCompanyGroupMember[];
  return (groups ?? []).map((g: { id: number; name: string; created_at?: string }) => ({
    id: g.id,
    name: g.name,
    created_at: g.created_at,
    members: memberList.filter((m) => m.group_id === g.id),
  }));
}

export async function createCompanyGroup(name: string): Promise<OwnerCompanyGroup> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.from('owner_company_groups').insert({ name: name.trim() }).select('*').single();
  if (error) throw error;
  return { id: data.id, name: data.name, created_at: data.created_at, members: [] };
}

export async function deleteCompanyGroup(groupId: number): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase.from('owner_company_groups').delete().eq('id', groupId);
  if (error) throw error;
}

export async function addOwnerToCompanyGroup(groupId: number, ownerId: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data: existing, error: existsErr } = await supabase
    .from('owner_company_group_members')
    .select('group_id')
    .eq('group_id', groupId)
    .eq('owner_id', ownerId)
    .maybeSingle();
  if (existsErr) throw existsErr;
  if (existing) return;
  const { error } = await supabase
    .from('owner_company_group_members')
    .insert({ group_id: groupId, owner_id: ownerId });
  if (error) throw error;
}

export async function removeOwnerFromCompanyGroup(groupId: number, ownerId: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase
    .from('owner_company_group_members')
    .delete()
    .eq('group_id', groupId)
    .eq('owner_id', ownerId);
  if (error) throw error;
}

/** Ensure company group ids reflect actual members after unlink operations. */
async function normalizeClientShareGroupAfterUnlink(groupId: number): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');

  const { data: members, error: memErr } = await supabase
    .from('owner_company_group_members')
    .select('owner_id')
    .eq('group_id', groupId);
  if (memErr) throw memErr;

  const ownerIds = [...new Set((members ?? []).map((m) => m.owner_id))];
  if (ownerIds.length >= 2) {
    // Keep valid group links for all member companies.
    const { data: memberCompanies } = await supabase
      .from('companies')
      .select('id')
      .in('owner_id', ownerIds);
    if ((memberCompanies ?? []).length > 0) {
      await supabase
        .from('companies')
        .update({ client_share_group_id: groupId, updated_at: new Date().toISOString() })
        .in(
          'id',
          (memberCompanies ?? []).map((c) => c.id)
        );
    }
    return;
  }

  // 0 or 1 member left: no real "shared" group remains; clear group references and memberships.
  const { data: linkedCompanies } = await supabase
    .from('companies')
    .select('id')
    .eq('client_share_group_id', groupId);
  if ((linkedCompanies ?? []).length > 0) {
    await supabase
      .from('companies')
      .update({ client_share_group_id: null, updated_at: new Date().toISOString() })
      .in(
        'id',
        (linkedCompanies ?? []).map((c) => c.id)
      );
  }
  await supabase.from('owner_company_group_members').delete().eq('group_id', groupId);
}

/** Look up owner_id by account email (auth.users). */
export async function lookupOwnerIdByEmail(email: string): Promise<string | null> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.rpc('owner_id_by_email', { p_email: email.trim() });
  if (error) throw error;
  return (data as string | null) ?? null;
}

// --- Platform super-admins ---

export async function fetchPlatformAdmins(): Promise<PlatformAdmin[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('platform_admins')
    .select('email, created_at')
    .order('email', { ascending: true });
  if (error) throw error;
  return (data ?? []) as PlatformAdmin[];
}

/** Grant super-admin access by email (must already be a platform admin to call). */
export async function addPlatformAdmin(email: string): Promise<PlatformAdmin> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const normalized = email.trim().toLowerCase();
  if (!normalized.includes('@')) throw new Error('Enter a valid email address.');
  const { data, error } = await supabase
    .from('platform_admins')
    .insert({ email: normalized })
    .select('email, created_at')
    .single();
  if (error) throw error;
  return data as PlatformAdmin;
}

/** Revoke super-admin access. The original/primary email cannot be removed. */
export async function removePlatformAdmin(email: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const normalized = email.trim().toLowerCase();
  const admins = await fetchPlatformAdmins();
  if (isProtectedPlatformAdmin(normalized, admins)) {
    throw new Error('The primary super-admin email cannot be removed.');
  }
  const { error } = await supabase.from('platform_admins').delete().eq('email', normalized);
  if (error) throw error;
}

// --- Collections team (sees every team's clients in Broker Risk) ---

export interface CollectionsUser {
  email: string;
  added_by: string | null;
  created_at: string;
}

export async function fetchCollectionsUsers(): Promise<CollectionsUser[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.from('collections_users').select('email, added_by, created_at').order('email', { ascending: true });
  if (error) throw error;
  return (data ?? []) as CollectionsUser[];
}

export async function addCollectionsUser(email: string, addedBy: string | null): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const normalized = email.trim().toLowerCase();
  if (!normalized.includes('@')) throw new Error('Enter a valid email address.');
  const { error } = await supabase.from('collections_users').insert({ email: normalized, added_by: addedBy });
  if (error) throw new Error(error.code === '23505' ? `${normalized} is already on the collections team.` : error.message);
}

export async function removeCollectionsUser(email: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase.from('collections_users').delete().eq('email', email.trim().toLowerCase());
  if (error) throw error;
}

// --- Companies (super admin provisioning) ---

function companyFromRow(row: {
  id: number;
  name: string;
  status: string;
  owner_id: string | null;
  client_share_group_id?: number | null;
  created_by?: string | null;
  created_at?: string;
  updated_at?: string;
}): Company {
  return {
    id: row.id,
    name: row.name,
    status: row.status === 'suspended' ? 'suspended' : 'active',
    owner_id: row.owner_id,
    client_share_group_id: row.client_share_group_id ?? null,
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function claimCompanyInvites(): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase.rpc('claim_company_invites');
  if (error) throw error;
}

export async function hasPendingInvite(email: string): Promise<boolean> {
  const supabase = getSupabase();
  if (!supabase) return false;
  const { data, error } = await supabase.rpc('has_pending_invite', { p_email: email.trim() });
  if (error) {
    console.warn('has_pending_invite:', error.message);
    return false;
  }
  return Boolean(data);
}

export async function fetchCompanyByOwnerId(ownerId: string): Promise<CompanyContext | null> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('companies')
    .select('id, name, status')
    .eq('owner_id', ownerId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    id: data.id,
    name: data.name,
    status: data.status === 'suspended' ? 'suspended' : 'active',
  };
}

export async function fetchCompanyForMember(ownerId: string): Promise<CompanyContext | null> {
  return fetchCompanyByOwnerId(ownerId);
}

export async function createCompanyWithTeamAdminInvite(
  name: string,
  teamAdminEmail: string,
  createdBy?: string | null
): Promise<{ company: Company; invite: CompanyInvite }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const email = teamAdminEmail.trim().toLowerCase();
  const { data: companyRow, error: companyErr } = await supabase
    .from('companies')
    .insert({
      name: name.trim(),
      status: 'active',
      created_by: createdBy ?? null,
    })
    .select('*')
    .single();
  if (companyErr) throw companyErr;
  const company = companyFromRow(companyRow);
  const { data: inviteRow, error: inviteErr } = await supabase
    .from('company_invites')
    .insert({
      company_id: company.id,
      email,
      role: 'team_admin',
    })
    .select('*')
    .single();
  if (inviteErr) throw inviteErr;
  return {
    company,
    invite: {
      id: inviteRow.id,
      company_id: inviteRow.company_id,
      email: inviteRow.email,
      role: 'team_admin',
      allowed_pages: null,
      claimed_at: inviteRow.claimed_at,
      claimed_by: inviteRow.claimed_by,
      created_at: inviteRow.created_at,
    },
  };
}

export async function updateCompanyStatus(companyId: number, status: CompanyStatus): Promise<Company> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('companies')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', companyId)
    .select('*')
    .single();
  if (error) throw error;
  return companyFromRow(data);
}

export async function fetchCompaniesForAdmin(): Promise<CompanyAdminRow[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data: companies, error } = await supabase
    .from('companies')
    .select('*')
    .order('name', { ascending: true });
  if (error) throw error;
  const list = (companies ?? []).map(companyFromRow);
  if (list.length === 0) return [];

  const companyIds = list.map((c) => c.id);
  const ownerIds = list.map((c) => c.owner_id).filter((id): id is string => id != null);

  const { data: invites } = await supabase
    .from('company_invites')
    .select('*')
    .in('company_id', companyIds)
    .eq('role', 'team_admin')
    .is('claimed_at', null);

  const { data: allInvites } = await supabase
    .from('company_invites')
    .select('company_id, email, role, claimed_at, claimed_by')
    .in('company_id', companyIds)
    .eq('role', 'team_admin');

  let memberCounts: Record<string, number> = {};
  if (ownerIds.length > 0) {
    const { data: members } = await supabase.from('team_members').select('owner_id');
    for (const m of members ?? []) {
      if (ownerIds.includes(m.owner_id)) {
        memberCounts[m.owner_id] = (memberCounts[m.owner_id] ?? 0) + 1;
      }
    }
  }

  let loanCounts: Record<string, number> = {};
  let batchCounts: Record<string, number> = {};
  if (ownerIds.length > 0) {
    const { data: loans } = await supabase.from('loans').select('owner_id');
    for (const l of loans ?? []) {
      if (l.owner_id && ownerIds.includes(l.owner_id)) {
        loanCounts[l.owner_id] = (loanCounts[l.owner_id] ?? 0) + 1;
      }
    }
    const { data: batches } = await supabase.from('worksheet_entries').select('owner_id');
    for (const b of batches ?? []) {
      if (b.owner_id && ownerIds.includes(b.owner_id)) {
        batchCounts[b.owner_id] = (batchCounts[b.owner_id] ?? 0) + 1;
      }
    }
  }

  const companyByOwner = new Map<string, Company>();
  for (const c of list) {
    if (c.owner_id) companyByOwner.set(c.owner_id, c);
  }

  const groupIds = [
    ...new Set(
      list.map((c) => c.client_share_group_id).filter((id): id is number => id != null)
    ),
  ];

  const membersByGroup = new Map<number, { owner_id: string }[]>();
  if (groupIds.length > 0) {
    const { data: groupMembers, error: gmErr } = await supabase
      .from('owner_company_group_members')
      .select('group_id, owner_id')
      .in('group_id', groupIds);
    if (gmErr) throw gmErr;
    for (const m of groupMembers ?? []) {
      const arr = membersByGroup.get(m.group_id) ?? [];
      arr.push({ owner_id: m.owner_id });
      membersByGroup.set(m.group_id, arr);
    }
  }

  return list.map((c) => {
    const pendingAdmin = (invites ?? []).find((i) => i.company_id === c.id);
    const claimed = (allInvites ?? []).filter((i) => i.company_id === c.id && i.claimed_at);
    // An active account's email is the invite its owner claimed, never someone else's.
    const teamAdminEmail =
      c.owner_id != null
        ? claimed.find((i) => i.claimed_by === c.owner_id)?.email ?? null
        : pendingAdmin?.email ?? claimed[0]?.email ?? null;
    const oid = c.owner_id ?? '';

    const linkedCompanies: CompanyClientLink[] = [];
    if (c.client_share_group_id && c.owner_id) {
      for (const m of membersByGroup.get(c.client_share_group_id) ?? []) {
        if (m.owner_id === c.owner_id) continue;
        const other = companyByOwner.get(m.owner_id);
        linkedCompanies.push({
          companyId: other?.id ?? 0,
          companyName: other?.name ?? `Account ${m.owner_id.slice(0, 8)}…`,
          ownerId: m.owner_id,
        });
      }
    }

    return {
      ...c,
      teamAdminEmail,
      teamAdminPending: c.owner_id == null && pendingAdmin != null,
      memberCount: oid ? (memberCounts[oid] ?? 0) : 0,
      loanCount: oid ? (loanCounts[oid] ?? 0) : 0,
      batchCount: oid ? (batchCounts[oid] ?? 0) : 0,
      clientShareGroupId: c.client_share_group_id ?? null,
      linkedCompanies,
    };
  });
}

async function fetchCompanyById(companyId: number): Promise<Company> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.from('companies').select('*').eq('id', companyId).single();
  if (error) throw error;
  return companyFromRow(data);
}

/**
 * Link two companies so worksheet/client lists are shared (owner_company_group_members).
 * Both must have an active team admin (owner_id set).
 */
export async function linkCompaniesForClientSharing(
  companyIdA: number,
  companyIdB: number
): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  if (companyIdA === companyIdB) throw new Error('Choose a different company to link.');

  const [a, b] = await Promise.all([fetchCompanyById(companyIdA), fetchCompanyById(companyIdB)]);
  if (!a.owner_id) throw new Error(`"${a.name}" has no active team admin yet.`);
  if (!b.owner_id) throw new Error(`"${b.name}" has no active team admin yet.`);

  if (
    a.client_share_group_id &&
    b.client_share_group_id &&
    a.client_share_group_id !== b.client_share_group_id
  ) {
    throw new Error(
      'One company is already linked to a different group. Unlink it first, then link again.'
    );
  }

  let groupId = a.client_share_group_id ?? b.client_share_group_id;
  if (!groupId) {
    const group = await createCompanyGroup(`Shared clients: ${a.name} + ${b.name}`);
    groupId = group.id;
  }

  await addOwnerToCompanyGroup(groupId, a.owner_id);
  await addOwnerToCompanyGroup(groupId, b.owner_id);

  const { error } = await supabase
    .from('companies')
    .update({ client_share_group_id: groupId, updated_at: new Date().toISOString() })
    .or(`id.eq.${companyIdA},id.eq.${companyIdB}`);
  if (error) throw error;

  const { data: members } = await supabase
    .from('owner_company_group_members')
    .select('owner_id')
    .eq('group_id', groupId);
  const ownerIds = (members ?? []).map((m) => m.owner_id);
  const { data: related } = await supabase
    .from('companies')
    .select('id')
    .in('owner_id', ownerIds);
  if (related?.length) {
    await supabase
      .from('companies')
      .update({ client_share_group_id: groupId })
      .in(
        'id',
        related.map((r) => r.id)
      );
  }
}

/** Link any existing account (by email) into a company's client-share group. */
export async function linkOwnerEmailToCompanyClientSharing(
  companyId: number,
  ownerEmail: string
): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const ownerId = await lookupOwnerIdByEmail(ownerEmail);
  if (!ownerId) throw new Error(`No account found for ${ownerEmail.trim()}.`);
  const company = await fetchCompanyById(companyId);
  if (!company.owner_id) throw new Error(`"${company.name}" has no active team admin yet.`);

  let groupId = company.client_share_group_id;
  if (!groupId) {
    const group = await createCompanyGroup(`Shared clients: ${company.name}`);
    groupId = group.id;
    await addOwnerToCompanyGroup(groupId, company.owner_id);
    await supabase.from('companies').update({ client_share_group_id: groupId }).eq('id', companyId);
  }

  const { data: existing } = await supabase
    .from('owner_company_group_members')
    .select('group_id')
    .eq('owner_id', ownerId);
  const otherGroups = (existing ?? []).filter((r) => r.group_id !== groupId);
  if (otherGroups.length > 0) {
    // Self-heal stale memberships from prior unlink cycles.
    for (const g of otherGroups) {
      await removeOwnerFromCompanyGroup(g.group_id, ownerId);
      await normalizeClientShareGroupAfterUnlink(g.group_id);
    }
  }

  await addOwnerToCompanyGroup(groupId, ownerId);

  const { data: otherCo } = await supabase
    .from('companies')
    .select('id')
    .eq('owner_id', ownerId)
    .maybeSingle();
  if (otherCo?.id) {
    await supabase.from('companies').update({ client_share_group_id: groupId }).eq('id', otherCo.id);
  }
}

/** Remove one company from its client-share group (worksheet clients no longer shared). */
export async function unlinkCompanyClientSharing(companyId: number): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const company = await fetchCompanyById(companyId);
  if (!company.owner_id || !company.client_share_group_id) return;

  await removeOwnerFromCompanyGroup(company.client_share_group_id, company.owner_id);
  const { error } = await supabase
    .from('companies')
    .update({ client_share_group_id: null, updated_at: new Date().toISOString() })
    .eq('id', companyId);
  if (error) throw error;
  await normalizeClientShareGroupAfterUnlink(company.client_share_group_id);
}

/** Remove a linked owner (by owner id) from the company's share group. */
export async function unlinkOwnerFromCompanyClientSharing(
  companyId: number,
  linkedOwnerId: string
): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const company = await fetchCompanyById(companyId);
  if (!company.client_share_group_id) return;

  await removeOwnerFromCompanyGroup(company.client_share_group_id, linkedOwnerId);

  const { data: otherCo } = await supabase
    .from('companies')
    .select('id')
    .eq('owner_id', linkedOwnerId)
    .maybeSingle();
  if (otherCo?.id) {
    await supabase
      .from('companies')
      .update({ client_share_group_id: null, updated_at: new Date().toISOString() })
      .eq('id', otherCo.id);
  }
  await normalizeClientShareGroupAfterUnlink(company.client_share_group_id);
}

export interface AdminLoanRow {
  loan: Loan;
  companyName: string | null;
  companyId: number | null;
}

/** Client insurance row enriched with company for platform admin views. */
export interface AdminInsuranceRow {
  insurance: ClientInsurance;
  companyName: string | null;
  companyId: number | null;
}

/** Map company owner_id → company id/name for admin joins. */
async function fetchOwnerToCompanyMap(): Promise<Map<string, { id: number; name: string }>> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data: companies } = await supabase.from('companies').select('id, name, owner_id');
  const ownerToCompany = new Map<string, { id: number; name: string }>();
  for (const c of companies ?? []) {
    if (c.owner_id) ownerToCompany.set(c.owner_id, { id: c.id, name: c.name });
  }
  return ownerToCompany;
}

/** All loans visible to platform admin (RLS). */
export async function fetchAllLoansForAdmin(companyId?: number | null): Promise<AdminLoanRow[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const ownerToCompany = await fetchOwnerToCompanyMap();
  const { data, error } = await supabase.from('loans').select('*').order('id', { ascending: false });
  if (error) throw error;
  const rows = (data ?? []) as LoanRow[];
  return rows
    .map((row) => {
      const loan = loanFromRow(row)!;
      const co = row.owner_id ? ownerToCompany.get(row.owner_id) : undefined;
      return {
        loan,
        companyName: co?.name ?? null,
        companyId: co?.id ?? null,
      };
    })
    .filter((r) => companyId == null || r.companyId === companyId);
}

/** All client insurance rows visible to platform admin (RLS). */
export async function fetchAllClientInsuranceForAdmin(
  companyId?: number | null
): Promise<AdminInsuranceRow[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const ownerToCompany = await fetchOwnerToCompanyMap();
  const { data, error } = await supabase
    .from('client_insurance')
    .select('*')
    .order('client', { ascending: true });
  if (error) throw error;
  const rows = (data ?? []) as ClientInsuranceRow[];
  return rows
    .map((row) => {
      const insurance = clientInsuranceFromRow(row)!;
      const co = row.owner_id ? ownerToCompany.get(row.owner_id) : undefined;
      return {
        insurance,
        companyName: co?.name ?? null,
        companyId: co?.id ?? null,
      };
    })
    .filter((r) => companyId == null || r.companyId === companyId);
}

/** Client registry row enriched with company for platform admin views. */
export interface AdminClientRow {
  client: Client;
  companyName: string | null;
  companyId: number | null;
}

/** All clients visible to platform admin (RLS). */
export async function fetchAllClientsForAdmin(
  companyId?: number | null
): Promise<AdminClientRow[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const ownerToCompany = await fetchOwnerToCompanyMap();
  const { data, error } = await supabase.from('clients').select('*').order('name', { ascending: true });
  if (error) throw error;
  const rows = (data ?? []) as ClientRow[];
  return rows
    .map((row) => {
      const client = clientFromRow(row)!;
      const co = row.owner_id ? ownerToCompany.get(row.owner_id) : undefined;
      return {
        client,
        companyName: co?.name ?? null,
        companyId: co?.id ?? null,
      };
    })
    .filter((r) => companyId == null || r.companyId === companyId);
}

/** Reserve row enriched with company for platform admin views. */
export interface AdminReserveRow {
  reserve: Reserve;
  companyName: string | null;
  companyId: number | null;
}

export interface AdminAaaDueRow {
  due: AaaDue;
  companyName: string | null;
  companyId: number | null;
}

export interface AdminAaaPaymentRow {
  payment: AaaPayment;
  companyName: string | null;
  companyId: number | null;
}

/** One client's latest portal A/R and recent sales (from the admin_ar_sales function). */
export interface AdminArRow {
  accountId: number;
  clientId: number | null;
  label: string;
  companyId: number | null;
  companyName: string | null;
  /** Day of the newest saved balance. */
  day: string | null;
  arBalance: number;
  /** Balance about 30 days before `day`; null without that history. */
  arBefore: number | null;
  creditLimit: number;
  cashReserves: number;
  escrowReserves: number;
  /** Open A/R by invoice age from the newest daily check that saved it; null before the first run after the update. */
  aging: { day: string; current: number; over45: number; over60: number } | null;
  /** Newest month first: first day of month, sales, invoices. */
  months: { month: string; sales: number | null; invoiceCount: number | null }[];
}

/** What a client merge moved. */
export interface MergeResult {
  loans: number;
  reserves: number;
  insurance: number;
  fuel_dues: number;
  fuel_payments: number;
}

/** Super admin: merge a duplicate client into the one to keep (same team). Permanent. */
export async function adminMergeClients(keepId: number, dropId: number): Promise<MergeResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.rpc('admin_merge_clients', { p_keep: keepId, p_drop: dropId });
  if (error) throw error;
  return data as MergeResult;
}

/** Super admin: merge one client name into another for a team (Clients-list records are joined when they exist). Permanent. */
export async function adminMergeClientNames(ownerId: string, keepName: string, dropName: string): Promise<MergeResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.rpc('admin_merge_client_names', { p_owner: ownerId, p_keep: keepName, p_drop: dropName });
  if (error) throw error;
  return data as MergeResult;
}

/** Super admin: move a client and everything written under it to another team. */
export async function adminTransferClient(fromOwnerId: string, toOwnerId: string, name: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase.rpc('admin_transfer_client', { p_from: fromOwnerId, p_to: toOwnerId, p_name: name });
  if (error) throw new Error(error.message);
}

/** One client's portal row from the admin_ar_sales function. */
function arRowFromJson(r: Record<string, unknown>, company: { companyId: number | null; companyName: string | null }): AdminArRow {
  return {
    accountId: Number(r.account_id),
    clientId: r.client_id == null ? null : Number(r.client_id),
    label: String(r.label ?? ''),
    ...company,
    day: r.day ? String(r.day) : null,
    arBalance: Number(r.ar_balance) || 0,
    arBefore: r.ar_30d_ago == null ? null : Number(r.ar_30d_ago),
    creditLimit: Number(r.credit_limit) || 0,
    cashReserves: Number(r.cash_reserves) || 0,
    escrowReserves: Number(r.escrow_reserves) || 0,
    aging:
      r.aging_current == null
        ? null
        : {
            day: String(r.aging_day),
            current: Number(r.aging_current) || 0,
            over45: Number(r.aging_over_45) || 0,
            over60: Number(r.aging_over_60) || 0,
          },
    months: ((r.months ?? []) as Record<string, unknown>[]).map((m) => ({
      month: String(m.month),
      sales: m.sales == null ? null : Number(m.sales),
      invoiceCount: m.invoice_count == null ? null : Number(m.invoice_count),
    })),
  };
}

/** Which clients have a web (portal) login and whether anything was pulled. Empty until the admin_ar_sales migration is applied. */
export async function fetchAdminPortalAccounts(): Promise<{ accounts: AdminArRow[]; owners: Map<number, string | null> }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const [co, res] = await Promise.all([supabase.from('companies').select('id, name, owner_id'), supabase.rpc('admin_ar_sales')]);
  const byOwner = new Map<string, { id: number; name: string }>();
  const owners = new Map<number, string | null>();
  for (const c of co.data ?? []) {
    owners.set(c.id, (c.owner_id as string | null) ?? null);
    if (c.owner_id) byOwner.set(c.owner_id, { id: c.id, name: c.name });
  }
  const accounts = res.error
    ? []
    : ((res.data ?? []) as Record<string, unknown>[]).map((r) => {
        const c = byOwner.get(String(r.owner_id));
        return arRowFromJson(r, { companyId: c?.id ?? null, companyName: c?.name ?? null });
      });
  return { accounts, owners };
}

/** Everything the Super Admin dashboard shows, read in one go (no polling). */
export interface AdminDashboardData {
  loans: AdminLoanRow[];
  reserves: AdminReserveRow[];
  clients: AdminClientRow[];
  insurance: AdminInsuranceRow[];
  dues: AdminAaaDueRow[];
  payments: AdminAaaPaymentRow[];
  /** Empty until the admin_ar_sales migration is applied. */
  ar: AdminArRow[];
  companies: { id: number; name: string; ownerId: string | null }[];
}

/** Days of AAA payment history the dashboard reads. */
const ADMIN_FUEL_HISTORY_DAYS = 120;

/**
 * Loads loans, reserves, clients, insurance and AAA fuel for every team in a single parallel read.
 * AAA tables only return rows for platform admins once the aaa_platform_admin_select migration is applied;
 * until then they come back empty rather than failing the whole dashboard.
 */
export async function fetchAdminDashboardData(): Promise<AdminDashboardData> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const since = new Date(Date.now() - ADMIN_FUEL_HISTORY_DAYS * 86400000).toISOString().slice(0, 10);
  const [co, loans, reserves, clients, insurance, dues, payments, arRes] = await Promise.all([
    supabase.from('companies').select('id, name, owner_id'),
    supabase.from('loans').select('*').order('id', { ascending: false }),
    supabase.from('reserves').select('*').order('id', { ascending: false }),
    supabase.from('clients').select('*').order('name', { ascending: true }),
    supabase.from('client_insurance').select('*').order('client', { ascending: true }),
    supabase.from('aaa_dues').select('*').or(`closed_at.is.null,week_start.gte.${since}`),
    supabase.from('aaa_payments').select('*').gte('payment_date', since).order('payment_date', { ascending: false }),
    supabase.rpc('admin_ar_sales'),
  ]);
  for (const r of [co, loans, reserves, clients, insurance]) if (r.error) throw r.error;

  const ownerToCompany = new Map<string, { id: number; name: string }>();
  for (const c of co.data ?? []) if (c.owner_id) ownerToCompany.set(c.owner_id, { id: c.id, name: c.name });
  const tag = (ownerId: string | null | undefined) => {
    const c = ownerId ? ownerToCompany.get(ownerId) : undefined;
    return { companyId: c?.id ?? null, companyName: c?.name ?? null };
  };

  return {
    loans: ((loans.data ?? []) as LoanRow[]).map((row) => ({ loan: loanFromRow(row)!, ...tag(row.owner_id) })),
    reserves: ((reserves.data ?? []) as ReserveRow[]).map((row) => ({ reserve: reserveFromRow(row)!, ...tag(row.owner_id) })),
    clients: ((clients.data ?? []) as ClientRow[]).map((row) => ({ client: clientFromRow(row)!, ...tag(row.owner_id) })),
    insurance: ((insurance.data ?? []) as ClientInsuranceRow[]).map((row) => ({
      insurance: clientInsuranceFromRow(row)!,
      ...tag(row.owner_id),
    })),
    dues: dues.error ? [] : ((dues.data ?? []) as AaaDueRow[]).map((row) => ({ due: aaaDueFromRow(row), ...tag(row.owner_id) })),
    payments: payments.error
      ? []
      : ((payments.data ?? []) as AaaPaymentRow[]).map((row) => ({ payment: aaaPaymentFromRow(row)!, ...tag(row.owner_id) })),
    ar: arRes.error ? [] : ((arRes.data ?? []) as Record<string, unknown>[]).map((r) => arRowFromJson(r, tag(r.owner_id as string | null))),
    companies: (co.data ?? []).map((c) => ({ id: c.id, name: c.name, ownerId: (c.owner_id as string | null) ?? null })),
  };
}

/** All worksheet entries for platform admin activity views. */
export async function fetchAllWorksheetEntriesForAdmin(
  companyId?: number | null
): Promise<WorksheetEntry[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data: companies } = await supabase.from('companies').select('id, owner_id');
  const ownerIds =
    companyId != null
      ? (companies ?? []).filter((c) => c.id === companyId).map((c) => c.owner_id).filter(Boolean)
      : (companies ?? []).map((c) => c.owner_id).filter(Boolean);
  const ownerSet = new Set(ownerIds as string[]);

  const { data, error } = await supabase
    .from('worksheet_entries')
    .select('*')
    .order('work_date', { ascending: false });
  if (error) throw error;
  return (data ?? [])
    .filter((row) => {
      const r = row as WorksheetEntryRow;
      if (companyId == null) return true;
      return ownerSet.has(r.owner_id);
    })
    .map((row) => worksheetEntryFromRow(row as WorksheetEntryRow)!)
    .filter(Boolean);
}

function loanFromRow(row: LoanRow | null): Loan | null {
  if (!row) return null;
  const paymentDates = Array.isArray(row.payment_dates) ? row.payment_dates : [];
  const rawNotes = Array.isArray(row.payment_notes) ? row.payment_notes : [];
  const total = row.total_installments ?? 0;
  const paymentNotes = Array.from({ length: total }, (_, i) => rawNotes[i] ?? '');
  const rawAmounts = Array.isArray(row.payment_amounts) ? row.payment_amounts : [];
  const paymentAmounts = rawAmounts
    .map((a) => Number(a))
    .filter((a) => Number.isFinite(a));
  const installmentPayments = parseInstallmentPayments(row.installment_payments, total);
  const providerType = (row.provider_type === 'Other' ? 'Other' : 'TruFunding') as LoanProviderType;
  return {
    id: row.id,
    owner_id: row.owner_id ?? undefined,
    client: row.client,
    ref: row.ref ?? '',
    total: Number(row.total),
    installment: Number(row.installment),
    paidCount: row.paid_count ?? 0,
    totalInstallments: total,
    startDate: row.start_date,
    freqDays: row.freq_days ?? 7,
    paymentDates,
    paymentNotes,
    paymentAmounts,
    installmentPayments,
    partialPaidAmount: Number(row.partial_paid_amount ?? 0) || 0,
    note: row.note ?? '',
    providerType,
    providerName: row.provider_name ?? '',
    factoringFee: Number(row.factoring_fee ?? 0),
    hidden: Boolean(row.hidden ?? false),
    deductionDay:
      row.deduction_day != null && row.deduction_day >= 0 && row.deduction_day <= 6
        ? Number(row.deduction_day)
        : null,
  };
}

/** Normalize jsonb installment_payments into LoanInstallmentPayment[][]. */
function parseInstallmentPayments(
  raw: LoanRow['installment_payments'],
  totalInstallments: number
): LoanInstallmentPayment[][] {
  const source = Array.isArray(raw) ? raw : [];
  const out: LoanInstallmentPayment[][] = [];
  const len = Math.max(totalInstallments, source.length);
  for (let i = 0; i < len; i++) {
    const slot = source[i];
    if (!Array.isArray(slot)) {
      out.push([]);
      continue;
    }
    out.push(
      slot
        .map((p) => {
          if (!p || typeof p !== 'object') return null;
          const amount = Number((p as LoanInstallmentPayment).amount);
          if (!Number.isFinite(amount)) return null;
          const by = (p as LoanInstallmentPayment).by;
          return {
            amount,
            date: String((p as LoanInstallmentPayment).date ?? ''),
            note: String((p as LoanInstallmentPayment).note ?? ''),
            ...(by ? { by: String(by) } : {}),
          };
        })
        .filter((p): p is LoanInstallmentPayment => p != null)
    );
  }
  return out;
}

function loanToRow(loan: Loan, ownerId?: string | null): Omit<LoanRow, 'id'> {
  const total = loan.totalInstallments ?? 0;
  const paymentNotes = (loan.paymentNotes ?? []).slice(0, total);
  while (paymentNotes.length < total) paymentNotes.push('');
  const paymentAmounts = (loan.paymentAmounts ?? [])
    .map((a) => Number(a))
    .filter((a) => Number.isFinite(a));
  const installmentPayments = parseInstallmentPayments(loan.installmentPayments, total);
  return {
    owner_id: ownerId ?? null,
    client: loan.client,
    ref: loan.ref || null,
    total: loan.total,
    installment: loan.installment,
    paid_count: loan.paidCount ?? 0,
    total_installments: total,
    start_date: loan.startDate,
    freq_days: loan.freqDays ?? 7,
    payment_dates: loan.paymentDates ?? [],
    payment_notes: paymentNotes,
    payment_amounts: paymentAmounts,
    installment_payments: installmentPayments,
    partial_paid_amount: Number(loan.partialPaidAmount ?? 0) || 0,
    note: loan.note || null,
    provider_type: loan.providerType ?? 'TruFunding',
    provider_name: loan.providerName || null,
    factoring_fee: loan.factoringFee ?? 0,
    hidden: loan.hidden ?? false,
    deduction_day: loan.deductionDay ?? null,
  };
}

function reserveFromRow(row: ReserveRow | null): Reserve | null {
  if (!row) return null;
  const installments = row.installments ?? 1;
  const rawNotes = Array.isArray(row.deduction_notes) ? row.deduction_notes : [];
  const deductionNotes = Array.from({ length: installments }, (_, i) => rawNotes[i] ?? '');
  return {
    id: row.id,
    owner_id: row.owner_id ?? undefined,
    client: row.client,
    amount: Number(row.amount),
    installments,
    date: row.date,
    freqDays: row.freq_days ?? 7,
    note: row.note ?? '',
    paidCount: row.paid_count ?? 0,
    deductionDates: Array.isArray(row.deduction_dates) ? row.deduction_dates : [],
    deductionNotes,
    createdAt: row.created_at,
  };
}

function reserveToRow(reserve: Reserve, ownerId?: string | null): Omit<ReserveRow, 'id'> {
  const installments = reserve.installments ?? 1;
  const deductionNotes = (reserve.deductionNotes ?? []).slice(0, installments);
  while (deductionNotes.length < installments) deductionNotes.push('');
  return {
    owner_id: ownerId ?? null,
    client: reserve.client,
    amount: reserve.amount,
    installments,
    date: reserve.date,
    freq_days: reserve.freqDays ?? 7,
    note: reserve.note || null,
    paid_count: reserve.paidCount ?? 0,
    deduction_dates: reserve.deductionDates ?? [],
    deduction_notes: deductionNotes,
  };
}

export async function fetchLoans(): Promise<Loan[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('loans')
    .select('*')
    .order('id', { ascending: true });
  if (error) throw error;
  return (data as LoanRow[] || []).map((row) => loanFromRow(row)!);
}

export async function fetchReserves(): Promise<Reserve[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('reserves')
    .select('*')
    .order('id', { ascending: true });
  if (error) throw error;
  return (data as ReserveRow[] || []).map((row) => reserveFromRow(row)!);
}

export async function insertLoan(loan: Omit<Loan, 'id'>, ownerId?: string | null): Promise<Loan> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = loanToRow(loan as Loan, ownerId);
  const { data, error } = await supabase.from('loans').insert(row).select('*').single();
  if (error) throw error;
  return loanFromRow(data as LoanRow)!;
}

export async function updateLoan(id: number, loan: Loan): Promise<Loan> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = loanToRow(loan, loan.owner_id ?? undefined);
  const { data, error } = await supabase.from('loans').update(row).eq('id', id).select('*').single();
  if (error) throw error;
  return loanFromRow(data as LoanRow)!;
}

export async function deleteLoanById(id: number): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase.from('loans').delete().eq('id', id);
  if (error) throw error;
}

export async function insertReserve(reserve: Omit<Reserve, 'id'>, ownerId?: string | null): Promise<Reserve> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = reserveToRow(reserve as Reserve, ownerId);
  const { data, error } = await supabase.from('reserves').insert(row).select('*').single();
  if (error) throw error;
  return reserveFromRow(data as ReserveRow)!;
}

export async function updateReserve(id: number, reserve: Reserve): Promise<Reserve> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = reserveToRow(reserve, reserve.owner_id ?? undefined);
  const { data, error } = await supabase.from('reserves').update(row).eq('id', id).select('*').single();
  if (error) throw error;
  return reserveFromRow(data as ReserveRow)!;
}

export async function deleteReserveById(id: number): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase.from('reserves').delete().eq('id', id);
  if (error) throw error;
}

// --- Client Insurance ---

export async function fetchClientInsurance(): Promise<ClientInsurance[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('client_insurance')
    .select('*')
    .order('client', { ascending: true });
  if (error) throw error;
  return (data as ClientInsuranceRow[] || []).map((row) => clientInsuranceFromRow(row)!);
}

/** Insurance lookup for worksheet alerts across all provisioned teams. */
export async function fetchWorksheetInsuranceLookup(): Promise<ClientInsurance[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.rpc('fetch_worksheet_insurance_lookup');
  if (error) throw error;
  return (data as ClientInsuranceRow[] || []).map((row) => clientInsuranceFromRow(row)!);
}

export async function insertClientInsurance(
  payload: Omit<ClientInsurance, 'id'>,
  ownerId?: string | null
): Promise<ClientInsurance> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = clientInsuranceToRow({ ...payload, id: 0 }, ownerId);
  const { data, error } = await supabase.from('client_insurance').insert(row).select('*').single();
  if (error) throw error;
  const inserted = clientInsuranceFromRow(data as ClientInsuranceRow)!;
  if (isCancellationWithDate(payload.status ?? '', payload.expiration_date ?? null) && payload.expiration_date) {
    await insertCancellationAuditRow(inserted.id, payload.expiration_date);
  }
  return inserted;
}

export async function updateClientInsuranceCancellation(
  id: number,
  expirationDate: string
): Promise<ClientInsurance> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('client_insurance')
    .update({
      status: 'cancellation',
      expiration_date: expirationDate,
      last_cancellation_date: expirationDate,
    })
    .eq('id', id)
    .select('*')
    .single();
  if (error) throw error;
  await insertCancellationAuditRow(id, expirationDate);
  return clientInsuranceFromRow(data as ClientInsuranceRow)!;
}

/** Where password-reset links open, even when the reset is sent from localhost. */
const LIVE_APP_URL = 'https://xrubic1.github.io/LoanTracker/';

/** Email a team member a link to choose a new password. */
export async function sendPasswordResetEmail(email: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
    redirectTo: (import.meta.env.VITE_APP_URL as string | undefined)?.trim() || LIVE_APP_URL,
  });
  if (error) throw new Error(error.message);
}

export async function updateClientInsurance(id: number, record: ClientInsurance): Promise<ClientInsurance> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = clientInsuranceToRow(record, record.owner_id ?? null);
  const { data, error } = await supabase.from('client_insurance').update(row).eq('id', id).select('*').single();
  if (error) throw error;
  const updated = clientInsuranceFromRow(data as ClientInsuranceRow)!;
  if (isCancellationWithDate(record.status ?? '', record.expiration_date ?? null) && record.expiration_date) {
    await insertCancellationAuditRow(id, record.expiration_date);
  }
  return updated;
}

export async function deleteClientInsuranceById(id: number): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase.from('client_insurance').delete().eq('id', id);
  if (error) throw error;
}

// --- Cancellation audit (full history per client) ---

function cancellationAuditFromRow(row: ClientInsuranceCancellationAuditRow | null): ClientInsuranceCancellationAudit | null {
  if (!row) return null;
  return {
    id: row.id,
    client_insurance_id: row.client_insurance_id,
    cancellation_date: row.cancellation_date,
    created_at: row.created_at,
  };
}

/** Inserts one audit row (called when client is saved with cancellation + date). */
async function insertCancellationAuditRow(clientInsuranceId: number, cancellationDate: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;
  await supabase.from('client_insurance_cancellation_audit').insert({
    client_insurance_id: clientInsuranceId,
    cancellation_date: cancellationDate,
  });
}

/** Fetches full cancellation history for a client (for Audit button). Newest first. */
export async function fetchCancellationAuditByClientId(
  clientInsuranceId: number
): Promise<ClientInsuranceCancellationAudit[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('client_insurance_cancellation_audit')
    .select('*')
    .eq('client_insurance_id', clientInsuranceId)
    .order('cancellation_date', { ascending: false });
  if (error) throw error;
  return (data as ClientInsuranceCancellationAuditRow[] || []).map((row) =>
    cancellationAuditFromRow(row)!
  );
}

// --- Insurance verification (one row per owner: last checked date + checked by) ---

function verificationFromRow(row: InsuranceVerificationRow | null): InsuranceVerification | null {
  if (!row) return null;
  return {
    id: row.id,
    owner_id: row.owner_id ?? null,
    last_checked_date: row.last_checked_date ?? null,
    checked_by: row.checked_by ?? null,
  };
}

/** Fetches the current owner's insurance verification record (at most one). */
export async function fetchInsuranceVerification(): Promise<InsuranceVerification | null> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('insurance_verification')
    .select('*')
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return verificationFromRow(data as InsuranceVerificationRow | null);
}

/** Creates or updates the insurance verification record for the given owner. */
export async function upsertInsuranceVerification(
  ownerId: string,
  payload: { last_checked_date: string; checked_by: string }
): Promise<InsuranceVerification> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = {
    owner_id: ownerId,
    last_checked_date: payload.last_checked_date,
    checked_by: payload.checked_by || null,
  };
  const { data, error } = await supabase
    .from('insurance_verification')
    .upsert(row, { onConflict: 'owner_id' })
    .select('*')
    .single();
  if (error) throw error;
  return verificationFromRow(data as InsuranceVerificationRow)!;
}

// --- Team members (for Users page) ---

function teamMemberFromRow(r: {
  owner_id: string;
  email: string;
  member_id: string | null;
  created_at: string;
  allowed_pages?: unknown;
}): TeamMember {
  return {
    owner_id: r.owner_id,
    email: r.email,
    member_id: r.member_id,
    created_at: r.created_at,
    allowed_pages: r.allowed_pages == null ? null : normalizeAllowedPages(r.allowed_pages),
  };
}

export async function fetchTeamMembers(ownerId: string): Promise<TeamMember[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('team_members')
    .select('*')
    .eq('owner_id', ownerId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map((r) => teamMemberFromRow(r));
}

/** Current user's team membership row (for tab permissions). */
export async function fetchMyTeamMembership(
  userId: string
): Promise<{ owner_id: string; allowed_pages: PageId[] | null } | null> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('team_members')
    .select('owner_id, allowed_pages')
    .eq('member_id', userId)
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    owner_id: data.owner_id,
    allowed_pages:
      data.allowed_pages == null ? null : normalizeAllowedPages(data.allowed_pages),
  };
}

export async function addTeamMember(ownerId: string, email: string): Promise<TeamMember> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('team_members')
    .insert({
      owner_id: ownerId,
      email: email.trim().toLowerCase(),
      allowed_pages: ['loans'],
    })
    .select('*')
    .single();
  if (error) throw error;
  return teamMemberFromRow(data);
}

/** 'other_team' asks to be called again with move; 'admin' is a team admin or super admin, who is never moved. */
export type SetMemberResult = 'ok' | 'other_team' | 'admin';

/** Add a team member, or with oldEmail correct one's address. */
export async function setTeamMember(email: string, oldEmail?: string, move = false): Promise<SetMemberResult> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.rpc('set_team_member', { p_email: email.trim().toLowerCase(), p_old_email: oldEmail ?? null, p_move: move });
  if (error) throw new Error(error.message);
  return data as SetMemberResult;
}

/** Owner updates which tabs a team member may access. */
export async function updateTeamMemberAllowedPages(
  ownerId: string,
  email: string,
  allowedPages: PageId[]
): Promise<TeamMember> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('team_members')
    .update({ allowed_pages: allowedPages })
    .eq('owner_id', ownerId)
    .eq('email', email.trim().toLowerCase())
    .select('*')
    .single();
  if (error) throw error;
  return teamMemberFromRow(data);
}

export async function removeTeamMember(ownerId: string, email: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase
    .from('team_members')
    .delete()
    .eq('owner_id', ownerId)
    .eq('email', email);
  if (error) throw error;
}

// --- AAA Payments ---

function isAaaPayee(value: string): value is AaaPayee {
  return (AAA_PAYEES as readonly string[]).includes(value);
}

function parseAaaDeductions(value: unknown): AaaDeduction[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((d) => ({
      amount: Number((d as AaaDeduction).amount) || 0,
      date: String((d as AaaDeduction).date ?? ''),
      note: (d as AaaDeduction).note ? String((d as AaaDeduction).note) : undefined,
      by: (d as AaaDeduction).by ? String((d as AaaDeduction).by) : undefined,
    }))
    .filter((d) => d.amount > 0 && d.date);
}

export function aaaPaymentFromRow(row: AaaPaymentRow | null): AaaPayment | null {
  if (!row) return null;
  const payee = isAaaPayee(row.payee) ? row.payee : 'AAA Lease';
  const paymentDate =
    row.payment_date ?? (row.created_at ? row.created_at.split('T')[0] : new Date().toISOString().split('T')[0]);
  return {
    id: row.id,
    owner_id: row.owner_id ?? undefined,
    client: row.client,
    payee,
    amount: Number(row.amount),
    paymentDate,
    createdAt: row.created_at,
    deductions: parseAaaDeductions(row.deductions),
    weekStart: row.week_start ?? null,
    receivedAt: row.received_at ?? null,
    notReceivedAt: row.not_received_at ?? null,
    notReceivedAckAt: row.not_received_ack_at ?? null,
    createdBy: row.created_by ?? null,
    fundsSentAt: row.funds_sent_at ?? null,
    deductedAckAt: row.deducted_ack_at ?? null,
    dueId: row.due_id ?? null,
    dueAmount: row.due_amount == null ? null : Number(row.due_amount),
  };
}

export async function fetchAaaPayments(): Promise<AaaPayment[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('aaa_payments')
    .select('*')
    .order('payment_date', { ascending: false })
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data as AaaPaymentRow[] || []).map((row) => aaaPaymentFromRow(row)!);
}

export async function insertAaaPayment(
  payload: Omit<AaaPayment, 'id' | 'createdAt'>,
  ownerId?: string | null
): Promise<AaaPayment> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = {
    owner_id: ownerId ?? null,
    client: payload.client,
    payee: payload.payee,
    amount: payload.amount,
    payment_date: payload.paymentDate,
    deductions: payload.deductions ?? [],
    week_start: payload.weekStart ?? null,
    due_id: payload.dueId ?? null,
    due_amount: payload.dueAmount ?? null,
  };
  const { data, error } = await supabase.from('aaa_payments').insert(row).select('*').single();
  if (error) throw error;
  return aaaPaymentFromRow(data as AaaPaymentRow)!;
}

export async function updateAaaPayment(id: number, payment: AaaPayment): Promise<AaaPayment> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const row = {
    owner_id: payment.owner_id ?? null,
    client: payment.client,
    payee: payment.payee,
    amount: payment.amount,
    payment_date: payment.paymentDate,
  };
  const { data, error } = await supabase.from('aaa_payments').update(row).eq('id', id).select('*').single();
  if (error) throw error;
  return aaaPaymentFromRow(data as AaaPaymentRow)!;
}

/** Dismiss the "payment not received" alert for these AAA payments (team side). */
export async function acknowledgeAaaNotReceived(ids: number[]): Promise<string> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const at = new Date().toISOString();
  if (ids.length === 0) return at;
  const { error } = await supabase.from('aaa_payments').update({ not_received_ack_at: at }).in('id', ids);
  if (error) throw error;
  return at;
}

/** Tick (or untick) that the funds for a deduction were sent. */
export async function setAaaFundsSent(id: number, sent: boolean): Promise<string | null> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const at = sent ? new Date().toISOString() : null;
  const { error } = await supabase.from('aaa_payments').update({ funds_sent_at: at }).eq('id', id);
  if (error) throw new Error(error.message);
  return at;
}

/** Dismiss the "fuel deducted" alert for these payments. */
export async function acknowledgeAaaDeducted(ids: number[]): Promise<string> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const at = new Date().toISOString();
  if (ids.length === 0) return at;
  const { error } = await supabase.from('aaa_payments').update({ deducted_ack_at: at }).in('id', ids);
  if (error) throw new Error(error.message);
  return at;
}

export async function deleteAaaPaymentById(id: number): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase.from('aaa_payments').delete().eq('id', id);
  if (error) throw error;
}

// --- Weekly AAA payments owed (aaa_dues) ---

export function aaaDueFromRow(row: AaaDueRow): AaaDue {
  return {
    id: row.id,
    owner_id: row.owner_id ?? undefined,
    client: row.client,
    payee: isAaaPayee(row.payee) ? row.payee : 'AAA Lease',
    amount: Number(row.amount),
    weekStart: row.week_start,
    deductions: parseAaaDeductions(row.deductions),
    closedAt: row.closed_at ?? null,
    createdAt: row.created_at,
    source: row.source === 'fuel' ? 'fuel' : 'team',
  };
}

/** Weekly AAA payments that are still open (not fully paid). */
export async function fetchOpenAaaDues(): Promise<AaaDue[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('aaa_dues')
    .select('*')
    .is('closed_at', null)
    .order('week_start', { ascending: true })
    .order('created_at', { ascending: true });
  if (error) throw error;
  return ((data as AaaDueRow[]) || []).map(aaaDueFromRow);
}

export async function insertAaaDue(
  payload: { client: string; payee: AaaPayee; amount: number; weekStart: string },
  ownerId?: string | null
): Promise<AaaDue> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('aaa_dues')
    .insert({
      owner_id: ownerId ?? null,
      client: payload.client.trim(),
      payee: payload.payee,
      amount: payload.amount,
      week_start: payload.weekStart,
    })
    .select('*')
    .single();
  if (error) throw error;
  return aaaDueFromRow(data as AaaDueRow);
}

/**
 * Post a deduction (partial or full) against a weekly AAA payment. Every deduction is saved as its own
 * AAA payment record so it can be tracked (and marked received) on its own. When the total reaches the
 * amount owed, the weekly payment closes and leaves the dashboard.
 */
export async function postAaaDueDeduction(
  due: AaaDue,
  deduction: AaaDeduction,
  ownerId?: string | null
): Promise<{ due: AaaDue; payment: AaaPayment }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const deductions = [...due.deductions, deduction];
  const paid = Math.round(deductions.reduce((n, d) => n + d.amount, 0) * 100) / 100;
  if (paid > due.amount + 0.001) throw new Error('That is more than is still owed for this week.');
  const closes = paid >= due.amount - 0.001;

  const payment = await insertAaaPayment(
    {
      client: due.client,
      payee: due.payee,
      amount: deduction.amount,
      paymentDate: deduction.date,
      deductions: [deduction],
      weekStart: due.weekStart,
      dueId: due.id,
      dueAmount: due.amount,
      owner_id: due.owner_id ?? ownerId ?? null,
    },
    due.owner_id ?? ownerId
  );

  const { data, error } = await supabase
    .from('aaa_dues')
    .update({ deductions, closed_at: closes ? new Date().toISOString() : null })
    .eq('id', due.id)
    .select('*')
    .single();
  if (error) {
    // Don't leave a payment record behind when the weekly payment could not be updated.
    await deleteAaaPaymentById(payment.id).catch(() => undefined);
    throw error;
  }
  return { due: aaaDueFromRow(data as AaaDueRow), payment };
}

export async function deleteAaaDueById(id: number): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { error } = await supabase.from('aaa_dues').delete().eq('id', id);
  if (error) throw error;
}

// --- BrokerSnapshot API monitoring ---

function syncRunFromRow(row: BrokerSnapshotSyncRunRow | null): BrokerSnapshotSyncRun | null {
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    trigger_source: row.trigger_source,
    clients_checked: row.clients_checked,
    cancellations_found: row.cancellations_found,
    errors_count: row.errors_count,
    error_summary: row.error_summary ?? null,
    started_at: row.started_at,
    finished_at: row.finished_at ?? null,
    created_at: row.created_at,
  };
}

function apiLogFromRow(row: BrokerSnapshotApiLogRow | null): BrokerSnapshotApiLog | null {
  if (!row) return null;
  return {
    id: row.id,
    sync_run_id: row.sync_run_id,
    client_insurance_id: row.client_insurance_id ?? null,
    owner_id: row.owner_id ?? null,
    client_name: row.client_name ?? null,
    mc: row.mc ?? null,
    dot: row.dot ?? null,
    request_path: row.request_path ?? null,
    http_status: row.http_status ?? null,
    success: row.success,
    error_message: row.error_message ?? null,
    response_summary: row.response_summary ?? null,
    cancellation_detected: row.cancellation_detected,
    cancellation_date: row.cancellation_date ?? null,
    duration_ms: row.duration_ms ?? null,
    created_at: row.created_at,
  };
}

function suggestionFromRow(
  row: BrokerSnapshotCancellationSuggestionRow | null
): BrokerSnapshotCancellationSuggestion | null {
  if (!row) return null;
  return {
    id: row.id,
    sync_run_id: row.sync_run_id ?? null,
    client_insurance_id: row.client_insurance_id,
    owner_id: row.owner_id ?? null,
    client_name: row.client_name ?? null,
    mc: row.mc ?? null,
    suggested_cancellation_date: row.suggested_cancellation_date,
    suggested_dot: row.suggested_dot ?? null,
    policy_number: row.policy_number ?? null,
    insurance_company: row.insurance_company ?? null,
    source_data: row.source_data ?? null,
    review_status: row.review_status,
    reviewed_by: row.reviewed_by ?? null,
    reviewed_at: row.reviewed_at ?? null,
    review_note: row.review_note ?? null,
    created_at: row.created_at,
  };
}

/** Fetch BrokerSnapshot sync runs within a date range (started_at). */
export async function fetchBrokerSnapshotSyncRuns(
  dateFrom: string,
  dateTo: string
): Promise<BrokerSnapshotSyncRun[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('brokersnapshot_sync_runs')
    .select('*')
    .gte('started_at', `${dateFrom}T00:00:00`)
    .lte('started_at', `${dateTo}T23:59:59`)
    .order('started_at', { ascending: false });
  if (error) throw error;
  return (data as BrokerSnapshotSyncRunRow[] || []).map((row) => syncRunFromRow(row)!);
}

export interface FetchBrokerSnapshotApiLogsOptions {
  syncRunId?: number;
  dateFrom?: string;
  dateTo?: string;
  successOnly?: boolean;
  errorsOnly?: boolean;
  cancellationsOnly?: boolean;
}

/** Fetch API logs with optional filters. */
export async function fetchBrokerSnapshotApiLogs(
  options: FetchBrokerSnapshotApiLogsOptions = {}
): Promise<BrokerSnapshotApiLog[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  let query = supabase.from('brokersnapshot_api_logs').select('*');
  if (options.syncRunId != null) query = query.eq('sync_run_id', options.syncRunId);
  if (options.dateFrom) query = query.gte('created_at', `${options.dateFrom}T00:00:00`);
  if (options.dateTo) query = query.lte('created_at', `${options.dateTo}T23:59:59`);
  if (options.successOnly) query = query.eq('success', true);
  if (options.errorsOnly) query = query.eq('success', false);
  if (options.cancellationsOnly) query = query.eq('cancellation_detected', true);
  const { data, error } = await query.order('created_at', { ascending: false }).limit(500);
  if (error) throw error;
  return (data as BrokerSnapshotApiLogRow[] || []).map((row) => apiLogFromRow(row)!);
}

/** Fetch pending cancellation suggestions (newest first). */
export async function fetchPendingCancellationSuggestions(
  ownerId?: string
): Promise<BrokerSnapshotCancellationSuggestion[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  let query = supabase
    .from('brokersnapshot_cancellation_suggestions')
    .select('*')
    .eq('review_status', 'pending');
  if (ownerId) query = query.eq('owner_id', ownerId);
  const { data, error } = await query.order('created_at', { ascending: false });
  if (error) throw error;
  return (data as BrokerSnapshotCancellationSuggestionRow[] || []).map((row) => suggestionFromRow(row)!);
}

/** Fetch recent suggestions (all statuses) for history. */
export async function fetchCancellationSuggestionsHistory(
  limit = 100
): Promise<BrokerSnapshotCancellationSuggestion[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('brokersnapshot_cancellation_suggestions')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data as BrokerSnapshotCancellationSuggestionRow[] || []).map((row) => suggestionFromRow(row)!);
}

/** Approve a suggestion: update client_insurance and mark suggestion approved. */
export async function approveCancellationSuggestion(
  suggestionId: number,
  userId: string
): Promise<BrokerSnapshotCancellationSuggestion> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');

  const { data: suggestionRow, error: fetchError } = await supabase
    .from('brokersnapshot_cancellation_suggestions')
    .select('*')
    .eq('id', suggestionId)
    .eq('review_status', 'pending')
    .single();
  if (fetchError) throw fetchError;
  const suggestion = suggestionFromRow(suggestionRow as BrokerSnapshotCancellationSuggestionRow)!;

  const { data: insuranceRow, error: insuranceError } = await supabase
    .from('client_insurance')
    .select('*')
    .eq('id', suggestion.client_insurance_id)
    .single();
  if (insuranceError) throw insuranceError;
  const insurance = clientInsuranceFromRow(insuranceRow as ClientInsuranceRow)!;

  await updateClientInsurance(suggestion.client_insurance_id, {
    ...insurance,
    status: 'cancellation',
    expiration_date: suggestion.suggested_cancellation_date,
    dot: suggestion.suggested_dot?.trim() || insurance.dot,
  });

  const { data: updated, error: updateError } = await supabase
    .from('brokersnapshot_cancellation_suggestions')
    .update({
      review_status: 'approved',
      reviewed_by: userId,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', suggestionId)
    .select('*')
    .single();
  if (updateError) throw updateError;
  return suggestionFromRow(updated as BrokerSnapshotCancellationSuggestionRow)!;
}

/** Apply FMCSA pending cancellation to client_insurance (with or without a suggestion row). */
export async function applyPendingCancellation(
  clientInsuranceId: number,
  cancellationDate: string,
  userId: string,
  suggestedDot?: string | null
): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');

  const { data: insuranceRow, error: insuranceError } = await supabase
    .from('client_insurance')
    .select('*')
    .eq('id', clientInsuranceId)
    .single();
  if (insuranceError) throw insuranceError;
  const insurance = clientInsuranceFromRow(insuranceRow as ClientInsuranceRow)!;

  await updateClientInsurance(clientInsuranceId, {
    ...insurance,
    status: 'cancellation',
    expiration_date: cancellationDate,
    dot: suggestedDot?.trim() || insurance.dot,
  });

  const { data: pendingSuggestion } = await supabase
    .from('brokersnapshot_cancellation_suggestions')
    .select('id')
    .eq('client_insurance_id', clientInsuranceId)
    .eq('review_status', 'pending')
    .maybeSingle();

  if (pendingSuggestion?.id) {
    await supabase
      .from('brokersnapshot_cancellation_suggestions')
      .update({
        review_status: 'approved',
        reviewed_by: userId,
        reviewed_at: new Date().toISOString(),
      })
      .eq('id', pendingSuggestion.id);
  }
}

/** True when a suggestion/log should not be bulk-approved. */
function isApprovablePendingCancellation(
  reason: unknown,
  alreadyInInsurance: unknown
): boolean {
  if (alreadyInInsurance === true) return false;
  if (reason === 'lapsed') return false;
  return reason === 'pending' || reason == null;
}

/** Approve FMCSA pending cancellations only (skips lapsed / already-recorded). */
export async function approveAllCancellationSuggestions(
  ownerId: string,
  userId: string,
  pendingLogs: BrokerSnapshotApiLog[] = []
): Promise<{ approved: number; failed: number; skipped: number }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');

  const seen = new Set<number>();
  let approved = 0;
  let failed = 0;
  let skipped = 0;

  for (const log of pendingLogs) {
    if (!log.cancellation_detected || !log.client_insurance_id) continue;
    if (log.owner_id && log.owner_id !== ownerId) continue;
    const date =
      log.cancellation_date ??
      (typeof log.response_summary?.pending_cancellation_date === 'string'
        ? log.response_summary.pending_cancellation_date
        : null);
    if (!date || seen.has(log.client_insurance_id)) continue;

    const { data: insuranceRow } = await supabase
      .from('client_insurance')
      .select('status, expiration_date')
      .eq('id', log.client_insurance_id)
      .maybeSingle();
    const status = (insuranceRow?.status ?? '').toLowerCase();
    const exp = insuranceRow?.expiration_date ?? null;
    const alreadyRecorded =
      status.includes('cancellation') && exp === date;
    if (!isApprovablePendingCancellation('pending', alreadyRecorded)) {
      skipped++;
      continue;
    }

    seen.add(log.client_insurance_id);
    try {
      await applyPendingCancellation(log.client_insurance_id, date, userId, log.dot);
      approved++;
    } catch {
      failed++;
    }
  }

  const pending = await fetchPendingCancellationSuggestions(ownerId);
  for (const suggestion of pending) {
    if (seen.has(suggestion.client_insurance_id)) continue;
    const reason = suggestion.source_data?.reason;
    const alreadyInInsurance = suggestion.source_data?.already_in_insurance;
    if (!isApprovablePendingCancellation(reason, alreadyInInsurance)) {
      skipped++;
      continue;
    }
    seen.add(suggestion.client_insurance_id);
    try {
      await approveCancellationSuggestion(suggestion.id, userId);
      approved++;
    } catch {
      failed++;
    }
  }

  return { approved, failed, skipped };
}

/** Date used for mistaken bulk "lapsed" approvals (Approve all on sync day). */
export const BROKERSNAPSHOT_BULK_ERROR_DATE = '2026-06-10';

/** Count client_insurance rows that match a bulk-error cancellation date. */
export function countBulkCancellationReverts(
  clientInsurance: ClientInsurance[],
  ownerId: string,
  cancellationDate: string = BROKERSNAPSHOT_BULK_ERROR_DATE
): number {
  return clientInsurance.filter(
    (c) =>
      (c.owner_id ?? ownerId) === ownerId &&
      (c.status ?? '').toLowerCase().includes('cancellation') &&
      c.expiration_date === cancellationDate
  ).length;
}

/** Revert mistaken bulk cancellations for one date (status → OK, clear expiration). */
export async function revertBulkIncorrectCancellations(
  ownerId: string,
  cancellationDate: string = BROKERSNAPSHOT_BULK_ERROR_DATE
): Promise<{ reverted_count: number; cancellation_date: string }> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.rpc('revert_brokersnapshot_bulk_cancellations', {
    p_owner_id: ownerId,
    p_cancellation_date: cancellationDate,
  });
  if (error) throw error;
  const result = (data ?? {}) as { reverted_count?: number; cancellation_date?: string };
  return {
    reverted_count: result.reverted_count ?? 0,
    cancellation_date: result.cancellation_date ?? cancellationDate,
  };
}

/** Clear BrokerSnapshot monitoring data for one owner team. */
export async function clearBrokerSnapshotMonitoringData(ownerId: string): Promise<{
  suggestions_deleted: number;
  logs_deleted: number;
  sync_runs_deleted: number;
}> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase.rpc('clear_brokersnapshot_monitoring_data', {
    p_owner_id: ownerId,
  });
  if (error) throw error;
  const result = (data ?? {}) as {
    suggestions_deleted?: number;
    logs_deleted?: number;
    sync_runs_deleted?: number;
  };
  return {
    suggestions_deleted: result.suggestions_deleted ?? 0,
    logs_deleted: result.logs_deleted ?? 0,
    sync_runs_deleted: result.sync_runs_deleted ?? 0,
  };
}

/** Reject a pending suggestion. */
export async function rejectCancellationSuggestion(
  suggestionId: number,
  userId: string,
  note?: string
): Promise<BrokerSnapshotCancellationSuggestion> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const { data, error } = await supabase
    .from('brokersnapshot_cancellation_suggestions')
    .update({
      review_status: 'rejected',
      reviewed_by: userId,
      reviewed_at: new Date().toISOString(),
      review_note: note?.trim() || null,
    })
    .eq('id', suggestionId)
    .eq('review_status', 'pending')
    .select('*')
    .single();
  if (error) throw error;
  return suggestionFromRow(data as BrokerSnapshotCancellationSuggestionRow)!;
}

/** Pull a useful string from a gateway / edge JSON error body. */
function messageFromEdgeBody(body: unknown): string | null {
  if (body == null) return null;
  if (typeof body === 'string') {
    const t = body.trim();
    return t || null;
  }
  if (typeof body !== 'object') return String(body);

  const o = body as Record<string, unknown>;
  const parts: string[] = [];

  // Supabase gateway often uses `msg`; our function uses `error` / `message`.
  for (const key of ['error', 'message', 'msg', 'detail', 'details', 'hint'] as const) {
    const v = o[key];
    if (typeof v === 'string' && v.trim()) parts.push(v.trim());
  }
  if (typeof o.code === 'string' && o.code.trim()) {
    parts.push(`code: ${o.code.trim()}`);
  }
  if (typeof o.name === 'string' && o.name.trim() && !parts.some((p) => p.includes(o.name as string))) {
    parts.push(`name: ${o.name.trim()}`);
  }

  // Nested error objects (rare)
  if (o.error && typeof o.error === 'object') {
    const nested = messageFromEdgeBody(o.error);
    if (nested) parts.push(nested);
  }

  const unique = [...new Set(parts.filter(Boolean))];
  return unique.length ? unique.join(' · ') : null;
}

/** Explain known platform failures with actionable next steps. */
function enrichKnownEdgeErrors(message: string, status?: number): string {
  const lower = message.toLowerCase();
  const isCompute =
    lower.includes('not having enough compute') ||
    lower.includes('worker_limit') ||
    lower.includes('cpu time') ||
    lower.includes('wall clock') ||
    lower.includes('memory limit') ||
    status === 546;

  if (isCompute) {
    return (
      `${message}\n\n` +
      'What this means: the brokersnapshot-sync Edge Function ran out of time/memory ' +
      '(usually from checking too many clients in one run).\n' +
      'Try: filter to one team and run Check API again, or check a smaller set from API Monitoring. ' +
      'Full details: Supabase → Edge Functions → brokersnapshot-sync → Logs.'
    );
  }

  if (status === 504 || lower.includes('timeout') || lower.includes('timed out')) {
    return (
      `${message}\n\n` +
      'The function timed out before finishing. Try one team at a time, or fewer clients per run.'
    );
  }

  if (status === 401 || status === 403) {
    return `${message}\n\nSign out and sign back in, then retry. Confirm your email is in platform_admins if this is a Super Admin check.`;
  }

  return message;
}

/**
 * Parse edge function invoke errors into a user-readable message.
 * Reads Response status + body (JSON or text) so gateway errors are not just "non-2xx".
 */
async function parseEdgeFunctionError(error: unknown): Promise<string> {
  const base = error instanceof Error ? error.message : String(error);
  const name =
    error instanceof Error && error.name && error.name !== 'Error' ? error.name : null;
  const ctx = (error as { context?: Response })?.context;
  const status =
    ctx && typeof (ctx as Response).status === 'number' ? (ctx as Response).status : undefined;
  const statusText =
    ctx && typeof (ctx as Response).statusText === 'string'
      ? (ctx as Response).statusText
      : undefined;

  let bodyMessage: string | null = null;
  let rawBody: string | null = null;

  if (ctx && typeof (ctx as Response).text === 'function') {
    try {
      // Prefer text() so we can show non-JSON bodies and still parse JSON when present.
      rawBody = await (ctx as Response).text();
      if (rawBody?.trim()) {
        try {
          bodyMessage = messageFromEdgeBody(JSON.parse(rawBody));
        } catch {
          bodyMessage = rawBody.trim().slice(0, 800);
        }
      }
    } catch {
      // Body may already be consumed; try json() as fallback.
      if (typeof (ctx as Response).json === 'function') {
        try {
          bodyMessage = messageFromEdgeBody(await (ctx as Response).json());
        } catch {
          // ignore
        }
      }
    }
  }

  const headerBits: string[] = [];
  if (status != null) headerBits.push(`HTTP ${status}${statusText ? ` ${statusText}` : ''}`);
  if (name) headerBits.push(name);

  let core = bodyMessage || base;
  if (!bodyMessage && rawBody?.trim() && rawBody.trim() !== base) {
    core = `${base} · ${rawBody.trim().slice(0, 400)}`;
  }
  if (headerBits.length && bodyMessage) {
    core = `${headerBits.join(' · ')}: ${bodyMessage}`;
  } else if (headerBits.length && !bodyMessage) {
    core = `${headerBits.join(' · ')}: ${base}`;
  }

  if (base.includes('Failed to send a request to the Edge Function')) {
    return (
      'Edge function not reachable. Deploy it with: supabase functions deploy brokersnapshot-sync ' +
      'and set BROKERSNAPSHOT_API_TOKEN in Supabase Dashboard → Edge Functions → Secrets.'
    );
  }

  return enrichKnownEdgeErrors(core, status);
}

export interface TriggerBrokerSnapshotSyncOptions {
  /** When set, only these client_insurance rows are checked (manual test mode). */
  clientInsuranceIds?: number[];
  /** Platform admin: limit sync to these company owner UUIDs. */
  ownerIds?: string[];
}

/** Trigger a manual BrokerSnapshot sync via edge function. */
export async function triggerBrokerSnapshotSync(
  options: TriggerBrokerSnapshotSyncOptions = {}
): Promise<{
  sync_run_id?: number;
  status?: string;
  clients_checked?: number;
  cancellations_found?: number;
  out_of_service_found?: number;
  errors_count?: number;
  cancellation_hits?: {
    client_insurance_id: number;
    client: string;
    mc: string;
    cancellation_date: string | null;
  }[];
  out_of_service_hits?: {
    client_insurance_id: number;
    client: string;
    mc: string;
    operating_status: string;
    app_status: string;
    status_updated: boolean;
  }[];
  error?: string;
  message?: string;
}> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const body: {
    trigger: 'manual';
    client_insurance_ids?: number[];
    owner_ids?: string[];
  } = { trigger: 'manual' };
  if (options.clientInsuranceIds?.length) {
    body.client_insurance_ids = options.clientInsuranceIds;
  }
  if (options.ownerIds?.length) {
    body.owner_ids = options.ownerIds;
  }
  const { data, error } = await supabase.functions.invoke('brokersnapshot-sync', {
    body,
  });
  if (error) {
    // On non-2xx, supabase-js may still put the JSON body in `data`.
    const fromData = messageFromEdgeBody(data);
    const parsed = await parseEdgeFunctionError(error);
    if (fromData && !parsed.toLowerCase().includes(fromData.toLowerCase().slice(0, 40))) {
      throw new Error(enrichKnownEdgeErrors(`${parsed}\n${fromData}`));
    }
    throw new Error(parsed);
  }
  const result = (data ?? {}) as {
    sync_run_id?: number;
    status?: string;
    clients_checked?: number;
    cancellations_found?: number;
    out_of_service_found?: number;
    errors_count?: number;
    cancellation_hits?: {
      client_insurance_id: number;
      client: string;
      mc: string;
      cancellation_date: string | null;
    }[];
    out_of_service_hits?: {
      client_insurance_id: number;
      client: string;
      mc: string;
      operating_status: string;
      app_status: string;
      status_updated: boolean;
    }[];
    error?: string;
    message?: string;
    msg?: string;
    code?: string;
  };
  if (result.error || result.msg) {
    throw new Error(
      enrichKnownEdgeErrors(messageFromEdgeBody(result) ?? result.error ?? result.msg ?? 'Sync failed')
    );
  }
  return result;
}
