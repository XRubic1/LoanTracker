import { CompaniesTab } from '@/components/superAdmin/CompaniesTab';
import { AdminDashboardTab } from '@/components/superAdmin/AdminDashboardTab';
import { AllLoansTab } from '@/components/superAdmin/AllLoansTab';
import { AllActivityTab } from '@/components/superAdmin/AllActivityTab';
import { CompanyGroupsTab } from '@/components/superAdmin/CompanyGroupsTab';
import { ClientInsuranceTab } from '@/components/superAdmin/ClientInsuranceTab';
import { MotusInsurancePage } from '@/pages/MotusInsurancePage';
import { DeductedInstallmentsTab } from '@/components/superAdmin/DeductedInstallmentsTab';
import { AdminClientsTab } from '@/components/superAdmin/AdminClientsTab';
import { AdminRunsTab } from '@/components/superAdmin/AdminRunsTab';
import { PlatformAdminsTab } from '@/components/superAdmin/PlatformAdminsTab';
import { useAuth } from '@/contexts/AuthContext';
import type { ClientInsurance } from '@/types';
import {
  SUPER_ADMIN_FILL_TABS,
  type SuperAdminTab,
} from '@/lib/superAdminTabs';

interface SuperAdminDashboardProps {
  /** Active section from the main Super Admin sidebar. */
  tab: SuperAdminTab;
  clientInsurance: ClientInsurance[];
  onUpdateCancellation: (id: number, expirationDate: string) => Promise<ClientInsurance>;
}

/**
 * Platform admin content pane. Section switching lives in the main sidebar.
 */
export function SuperAdminDashboard({ tab, clientInsurance, onUpdateCancellation }: SuperAdminDashboardProps) {
  const { user } = useAuth();
  const fillsViewport = SUPER_ADMIN_FILL_TABS.has(tab);

  return (
    <div
      className={`h-full min-h-0 ${
        fillsViewport ? 'overflow-hidden' : 'overflow-auto admin-table-scroll'
      }`}
    >
      {tab === 'dashboard' && <AdminDashboardTab />}
      {tab === 'loans' && <AllLoansTab />}
      {tab === 'clients' && <AdminClientsTab />}
      {tab === 'insurance' && <ClientInsuranceTab />}
      {tab === 'motus' && (
        <MotusInsurancePage clientInsurance={clientInsurance} onUpdateCancellation={onUpdateCancellation} />
      )}
      {tab === 'deductions' && <DeductedInstallmentsTab />}
      {tab === 'companies' && <CompaniesTab createdBy={user?.id ?? null} />}
      {tab === 'activity' && <AllActivityTab />}
      {tab === 'groups' && <CompanyGroupsTab />}
      {tab === 'runs' && <AdminRunsTab />}
      {tab === 'superAdmins' && <PlatformAdminsTab />}
    </div>
  );
}
