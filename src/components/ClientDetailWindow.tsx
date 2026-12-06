import { useMemo } from 'react';
import { buildAdminDashboard, clientKey } from '@/lib/adminDashboard';
import { ClientDetail } from '@/components/superAdmin/AdminDashboardTab';
import type { AaaDue, Client, ClientInsurance, Loan, Reserve } from '@/types';

const todayLocal = () => {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
};

/** The client detail window for a team's own data (loans, reserves, fuel, insurance, registry). */
export function ClientDetailWindow({
  name,
  clients,
  loans,
  reserves,
  aaaDues,
  clientInsurance,
  onClose,
}: {
  name: string;
  clients: Client[];
  loans: Loan[];
  reserves: Reserve[];
  aaaDues: AaaDue[];
  clientInsurance: ClientInsurance[];
  onClose: () => void;
}) {
  const client = useMemo(() => {
    const none = { companyId: null, companyName: null };
    const dash = buildAdminDashboard(
      {
        loans: loans.map((loan) => ({ loan, ...none })),
        reserves: reserves.map((reserve) => ({ reserve, ...none })),
        clients: clients.map((c) => ({ client: c, ...none })),
        insurance: clientInsurance.map((insurance) => ({ insurance, ...none })),
        dues: aaaDues.map((due) => ({ due, ...none })),
        payments: [],
      },
      todayLocal()
    );
    return dash.clients.find((c) => c.key === clientKey(null, name)) ?? null;
  }, [name, clients, loans, reserves, aaaDues, clientInsurance]);

  if (!client) return null;
  return <ClientDetail c={client} onClose={onClose} />;
}
