/** Super Admin section ids (sidebar + dashboard content). */
export type SuperAdminTab =
  | 'dashboard'
  | 'loans'
  | 'clients'
  | 'insurance'
  | 'motus'
  | 'deductions'
  | 'companies'
  | 'activity'
  | 'groups'
  | 'runs'
  | 'superAdmins';

export const SUPER_ADMIN_BASE_TABS: { id: SuperAdminTab; label: string }[] = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'loans', label: 'Loans' },
  { id: 'clients', label: 'Clients' },
  { id: 'insurance', label: 'Client Insurance' },
  { id: 'motus', label: 'MOTUS' },
  { id: 'deductions', label: 'Deducted' },
  { id: 'companies', label: 'Companies' },
  { id: 'activity', label: 'Activity' },
  { id: 'groups', label: 'Client groups' },
  { id: 'runs', label: 'Automatic runs' },
  { id: 'superAdmins', label: 'Super admins' },
];

/** Tabs that fill the viewport (no page scroll). */
export const SUPER_ADMIN_FILL_TABS = new Set<SuperAdminTab>([
  'dashboard',
  'loans',
  'clients',
  'insurance',
  'deductions',
  'activity',
]);

/** Nav items shown in the main sidebar for platform admins. */
export function getSuperAdminNavTabs(): { id: SuperAdminTab; label: string }[] {
  return SUPER_ADMIN_BASE_TABS;
}
