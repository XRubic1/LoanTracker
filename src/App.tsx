import { useState, useCallback, useRef, useMemo, useEffect } from 'react';
import type { PageId } from '@/types';
import { Spinner } from '@/components/Spinner';
import { Sidebar, pageLabel } from '@/components/Sidebar';
import { AppNotifications } from '@/components/AppNotifications';
import { getWeekRange } from '@/lib/utils';
import { OverviewPage } from '@/pages/OverviewPage';
import { OverviewV2 } from '@/pages/OverviewV2';
import { LoansPage } from '@/pages/LoansPage';
import { ReservesPage } from '@/pages/ReservesPage';
import { ClientReservesPage } from '@/pages/ClientReservesPage';
import { DailySummaryPage } from '@/pages/DailySummaryPage';
import { ClosedPage } from '@/pages/ClosedPage';
import { AaaPaymentsPage } from '@/pages/AaaPaymentsPage';
import { newFuelDeductions, useLocalDismissed } from '@/lib/aaaAlerts';
import { ClientInsurancePage } from '@/pages/ClientInsurancePage';
import { MotusInsurancePage } from '@/pages/MotusInsurancePage';
import { UploadPage } from '@/pages/UploadPage';
import { DownloadPage } from '@/pages/DownloadPage';
import { ClientAnalysisPage } from '@/pages/ClientAnalysisPage';
import { BrokerConcentrationPage } from '@/pages/BrokerConcentrationPage';
import { BrokerGrowthPage } from '@/pages/BrokerGrowthPage';
import { BatchesPage } from '@/pages/BatchesPage';
import { ClientsPage } from '@/pages/ClientsPage';
import { AgingPage } from '@/pages/AgingPage';
import { AgingInvoicesPage } from '@/pages/AgingInvoicesPage';
import { BrokerRiskPage } from '@/pages/BrokerRiskPage';
import { BrokerCreditPage } from '@/pages/BrokerCreditPage';
import { BrokersPage } from '@/pages/BrokersPage';
import { WorksheetPage } from '@/pages/WorksheetPage';
import { UserActivityPage } from '@/pages/UserActivityPage';
import { ApiMonitoringPage } from '@/pages/ApiMonitoringPage';
import { V2Header } from '@/components/v2/V2Header';
import { useUiV2 } from '@/lib/uiV2';
import { SuperAdminDashboard } from '@/pages/SuperAdminDashboard';
import { CompanySuspendedBanner } from '@/components/CompanySuspendedBanner';
import { TeamAdminWelcome } from '@/components/TeamAdminWelcome';
import { NewVersionPopup } from '@/components/NewVersionPopup';
import { EmptyWorkspace } from '@/components/EmptyWorkspace';
import { UsersPage } from '@/pages/UsersPage';
import { AddClientModal } from '@/components/modals/AddClientModal';
import { EditClientModal } from '@/components/modals/EditClientModal';
import { ClientDetailModal } from '@/components/modals/ClientDetailModal';
import { uniqueClientNames } from '@/lib/clientPick';
import { ClientProfile } from '@/components/ClientProfile';
import { WorksheetEntryModal } from '@/components/modals/WorksheetEntryModal';
import { ImportClientsModal } from '@/components/modals/ImportClientsModal';
import { normalizeClientName } from '@/lib/importClients';
import { AuthPage } from '@/pages/AuthPage';
import { SetPasswordPage } from '@/pages/SetPasswordPage';
import { LoanDetailModal } from '@/components/modals/LoanDetailModal';
import { ReserveDetailModal } from '@/components/modals/ReserveDetailModal';
import { CloseInstallmentModal } from '@/components/modals/CloseInstallmentModal';
import { CloseDeductionModal } from '@/components/modals/CloseDeductionModal';
import { AddLoanModal } from '@/components/modals/AddLoanModal';
import { AddReserveModal } from '@/components/modals/AddReserveModal';
import { AddClientInsuranceModal } from '@/components/modals/AddClientInsuranceModal';
import { ClientInsuranceDetailModal } from '@/components/modals/ClientInsuranceDetailModal';
import { EditClientInsuranceModal } from '@/components/modals/EditClientInsuranceModal';
import { EditAaaPaymentModal } from '@/components/modals/EditAaaPaymentModal';
import type { Client, Loan } from '@/types';
import { buildPostInstallmentPayment, confirmSecondCloseInWeek } from '@/lib/loanPaymentActions';
import { useAuth } from '@/contexts/AuthContext';
import { MotusAutoCheckContext } from '@/contexts/MotusAutoCheckContext';
import { useMotusAutoCheck } from '@/hooks/useMotusAutoCheck';
import { useBrokerLimitWarnings } from '@/hooks/useBrokerLimitWarnings';
import { countMotusIssues } from '@/lib/motusAutoCheck';
import type { MotusTab } from '@/pages/MotusInsurancePage';
import { useData } from '@/hooks/useData';
import {
  getNotificationsHidden,
  hasActiveNotifications,
  setNotificationsHidden,
} from '@/lib/notificationsBanner';
import { canAccessPage, getDefaultPageForUser } from '@/lib/tabPermissions';
import { OnboardingTutorial } from '@/components/OnboardingTutorial';
import type { SuperAdminTab } from '@/lib/superAdminTabs';

export default function App() {
  const {
    session,
    user,
    effectiveOwnerId,
    isOwner,
    memberAllowedPages,
    userRole,
    isPlatformAdmin: showAdminNav,
    loading: authLoading,
    passwordRecovery,
    signOut,
  } = useAuth();
  const [page, setPage] = useState<PageId>('overview');
  const [uiV2] = useUiV2();
  useEffect(() => {
    document.documentElement.classList.toggle('ui-v2', uiV2);
    return () => document.documentElement.classList.remove('ui-v2');
  }, [uiV2]);
  const [adminTab, setAdminTab] = useState<SuperAdminTab>('dashboard');
  const [loanDetailId, setLoanDetailId] = useState<number | null>(null);
  const [reserveDetailId, setReserveDetailId] = useState<number | null>(null);
  const [overviewCloseInstallmentLoanId, setOverviewCloseInstallmentLoanId] = useState<number | null>(null);
  const [overviewCloseDeductionReserveId, setOverviewCloseDeductionReserveId] = useState<number | null>(null);
  const [addLoanOpen, setAddLoanOpen] = useState(false);
  const [addReserveOpen, setAddReserveOpen] = useState(false);
  const [addClientInsuranceOpen, setAddClientInsuranceOpen] = useState(false);
  const [clientInsuranceDetailId, setClientInsuranceDetailId] = useState<number | null>(null);
  const [editClientInsuranceId, setEditClientInsuranceId] = useState<number | null>(null);
  const [editAaaPaymentId, setEditAaaPaymentId] = useState<number | null>(null);
  const [addClientOpen, setAddClientOpen] = useState(false);
  const [clientDetailId, setClientDetailId] = useState<number | null>(null);
  /** The client whose full profile is open (its name, as written where it was clicked). */
  const [profileName, setProfileName] = useState<string | null>(null);
  /** The Client Portfolio opens the profile as a movable window; the other tabs slide it in from the right. */
  const [profileWindowed, setProfileWindowed] = useState(false);
  const closeProfile = () => {
    setProfileName(null);
    setProfileWindowed(false);
  };
  const [editClientId, setEditClientId] = useState<number | null>(null);
  const [worksheetEntryId, setWorksheetEntryId] = useState<number | null>(null);
  const [importClientsOpen, setImportClientsOpen] = useState(false);
  const [addClientInsuranceInitialName, setAddClientInsuranceInitialName] = useState('');
  const [notificationsHidden, setNotificationsHiddenState] = useState(getNotificationsHidden);
  const [tutorialReplay, setTutorialReplay] = useState(0);

  /** Only the account owner (admin) may delete or reverse loans/reserves. */
  const runIfAccountAdmin = useCallback(
    (action: () => void) => {
      if (!isOwner) {
        window.alert('Only the account admin can delete or reverse payments.');
        return;
      }
      action();
    },
    [isOwner]
  );

  const toggleNotificationsHidden = useCallback(() => {
    setNotificationsHiddenState((prev) => {
      const next = !prev;
      setNotificationsHidden(next);
      return next;
    });
  }, []);

  const {
    loans,
    reserves,
    loading,
    error,
    configMissing,
    refetch,
    addLoan,
    updateLoanById,
    removeLoan,
    markLoanPaid,
    reverseLoanPayment,
    closeLoan,
    addReserve,
    updateReserveById,
    removeReserve,
    markReservePaid,
    reverseReserveDeduction,
    closeReserve,
    clientInsurance,
    insuranceVerification,
    addClientInsurance,
    updateClientInsuranceById,
    updateClientInsuranceCancellationById,
    removeClientInsurance,
    updateInsuranceVerification,
    aaaPayments,
    aaaDues,
    addAaaDue,
    postAaaDeduction,
    removeAaaDue,
    dismissAaaNotReceived,
    dismissAaaDeducted,
    setAaaPaymentFundsSent,
    addAaaPayment,
    updateAaaPaymentById,
    removeAaaPayment,
    clients,
    worksheetClients,
    worksheetClientInsurance,
    worksheetEntries,
    addClient,
    updateClientById,
    removeClient,
    addWorksheetEntry,
    updateWorksheetEntryById,
    removeWorksheetEntry,
    clearWorksheetActivityInRange,
  } = useData(effectiveOwnerId ?? null, user?.id ?? null, user?.email ?? undefined);
  const motusAuto = useMotusAutoCheck(effectiveOwnerId ?? null);
  const [motusTab, setMotusTab] = useState<MotusTab>('check');
  const motusIssueCount = countMotusIssues(motusAuto.data, clientInsurance);
  const brokerLimitWarnings = useBrokerLimitWarnings(!!user && !showAdminNav);
  // The super admin is told about every team's deductions; a team only about its own.
  const [adminDismissed, dismissLocally] = useLocalDismissed();
  const fuelDeductions = newFuelDeductions(aaaPayments, user?.id, showAdminNav ? null : effectiveOwnerId).filter(
    (p) => !adminDismissed.has(p.id)
  );
  const dismissFuelDeductions = (ids: number[]) => {
    const own = aaaPayments.filter((p) => ids.includes(p.id) && p.owner_id === effectiveOwnerId).map((p) => p.id);
    if (own.length > 0) void dismissAaaDeducted(own);
    dismissLocally(ids.filter((id) => !own.includes(id)));
  };

  /** Every client a loan or reserve may be created for (the Clients list and the insurance roster). */
  const pickableClients = useMemo(() => uniqueClientNames(clients.map((c) => c.name), clientInsurance.map((c) => c.client)), [clients, clientInsurance]);
  const tabAccess = useMemo(
    () => ({
      isOwner,
      showAdmin: showAdminNav,
      allowedPages: memberAllowedPages,
      userRole,
    }),
    [isOwner, showAdminNav, memberAllowedPages, userRole]
  );

  const initialLandingSet = useRef(false);

  useEffect(() => {
    if (!user) {
      initialLandingSet.current = false;
      return;
    }
    if (authLoading || effectiveOwnerId == null) return;

    if (!initialLandingSet.current) {
      if (showAdminNav) {
        setPage('admin');
        setAdminTab('dashboard');
      } else {
        setPage(getDefaultPageForUser(tabAccess));
      }
      initialLandingSet.current = true;
      return;
    }

    if (!canAccessPage(page, tabAccess)) {
      setPage(getDefaultPageForUser(tabAccess));
    }
  }, [page, tabAccess, user, authLoading, effectiveOwnerId, showAdminNav]);

  const showMemberEmptyWorkspace =
    userRole === 'team_member' &&
    loans.length === 0 &&
    (memberAllowedPages?.length ?? 0) <= 2 &&
    (memberAllowedPages?.includes('loans') ?? false);

  const showNotificationsToggle = useMemo(
    () =>
      hasActiveNotifications(
        loans,
        clientInsurance,
        // New-client review is team-only — exclude for Super Admin portal users.
        showAdminNav ? [] : clients,
        0,
        0,
        0,
        brokerLimitWarnings.length
      ),
    [loans, clientInsurance, clients, showAdminNav, brokerLimitWarnings.length]
  );

  const selectedClientInsurance =
    clientInsuranceDetailId != null
      ? clientInsurance.find((c) => c.id === clientInsuranceDetailId) ?? null
      : null;
  const editingClientInsurance =
    editClientInsuranceId != null
      ? clientInsurance.find((c) => c.id === editClientInsuranceId) ?? null
      : null;
  const editingAaaPayment =
    editAaaPaymentId != null ? aaaPayments.find((p) => p.id === editAaaPaymentId) ?? null : null;
  const selectedClient =
    clientDetailId != null ? clients.find((c) => c.id === clientDetailId) ?? null : null;
  const editingClient = editClientId != null ? clients.find((c) => c.id === editClientId) ?? null : null;
  const editingWorksheetEntry =
    worksheetEntryId != null ? worksheetEntries.find((e) => e.id === worksheetEntryId) ?? null : null;

  const selectedLoan = loanDetailId != null ? loans.find((l) => l.id === loanDetailId) ?? null : null;
  const selectedReserve =
    reserveDetailId != null ? reserves.find((r) => r.id === reserveDetailId) ?? null : null;
  const overviewCloseInstallmentLoan =
    overviewCloseInstallmentLoanId != null
      ? loans.find((l) => l.id === overviewCloseInstallmentLoanId) ?? null
      : null;
  const overviewCloseDeductionReserve =
    overviewCloseDeductionReserveId != null
      ? reserves.find((r) => r.id === overviewCloseDeductionReserveId) ?? null
      : null;

  const handleLoanMarkPaid = useCallback(async () => {
    if (loanDetailId == null) return;
    await markLoanPaid(loanDetailId);
  }, [loanDetailId, markLoanPaid]);

  const handleLoanReverse = useCallback(async () => {
    if (loanDetailId == null) return;
    await reverseLoanPayment(loanDetailId);
  }, [loanDetailId, reverseLoanPayment]);

  const handleLoanToggleHidden = useCallback(async (hidden: boolean) => {
    if (selectedLoan == null) return;
    const updated: Loan = { ...selectedLoan, hidden };
    await updateLoanById(selectedLoan.id, updated);
  }, [selectedLoan, updateLoanById]);

  const handleLoanDelete = useCallback(async () => {
    if (loanDetailId == null) return;
    await removeLoan(loanDetailId);
    setLoanDetailId(null);
  }, [loanDetailId, removeLoan]);

  const handleReserveMarkDeducted = useCallback(async () => {
    if (reserveDetailId == null) return;
    await markReservePaid(reserveDetailId);
  }, [reserveDetailId, markReservePaid]);

  const handleReserveReverse = useCallback(async () => {
    if (reserveDetailId == null) return;
    await reverseReserveDeduction(reserveDetailId);
  }, [reserveDetailId, reverseReserveDeduction]);

  const handleReserveDelete = useCallback(async () => {
    if (reserveDetailId == null) return;
    await removeReserve(reserveDetailId);
    setReserveDetailId(null);
  }, [reserveDetailId, removeReserve]);

  const handleCloseLoan = useCallback(async () => {
    if (loanDetailId == null) return;
    await closeLoan(loanDetailId);
  }, [loanDetailId, closeLoan]);

  const handleCloseReserve = useCallback(async () => {
    if (reserveDetailId == null) return;
    await closeReserve(reserveDetailId);
  }, [reserveDetailId, closeReserve]);

  const handleLoanUpdateInstallmentNote = useCallback(
    async (index: number, note: string) => {
      if (selectedLoan == null) return;
      const notes = [...(selectedLoan.paymentNotes ?? [])];
      while (notes.length <= index) notes.push('');
      notes[index] = note;
      await updateLoanById(selectedLoan.id, { ...selectedLoan, paymentNotes: notes });
    },
    [selectedLoan, updateLoanById]
  );

  const handleLoanUpdateDeductionDay = useCallback(
    async (day: number | null) => {
      if (selectedLoan == null) return;
      await updateLoanById(selectedLoan.id, { ...selectedLoan, deductionDay: day });
    },
    [selectedLoan, updateLoanById]
  );

  /** Post payment toward the open installment from LoanDetailModal (partial / full / overpay). */
  const handleLoanCloseInstallmentWithNote = useCallback(
    async (index: number, note: string, paidDate: string, paymentAmount: number) => {
      if (selectedLoan == null || index !== selectedLoan.paidCount) return;
      const result = buildPostInstallmentPayment(
        selectedLoan,
        paymentAmount,
        note,
        paidDate,
        user?.email ?? undefined
      );
      if (!result.ok) {
        window.alert(result.error);
        throw new Error(result.error);
      }
      if (!confirmSecondCloseInWeek(selectedLoan, result.loan, paidDate)) {
        throw new Error('Cancelled — no installment was closed.');
      }
      await updateLoanById(selectedLoan.id, result.loan);
      if (result.message) window.alert(result.message);
    },
    [selectedLoan, updateLoanById, user?.email]
  );

  /** Update the paid date for an already-closed installment. */
  const handleLoanUpdatePaymentDate = useCallback(
    async (index: number, date: string) => {
      if (selectedLoan == null) return;
      const loan = selectedLoan;
      const paymentDates = [...(loan.paymentDates ?? [])];
      while (paymentDates.length <= index) paymentDates.push('');
      paymentDates[index] = date;
      await updateLoanById(loan.id, { ...loan, paymentDates });
    },
    [selectedLoan, updateLoanById]
  );

  const handleReserveUpdateDeductionNote = useCallback(
    async (index: number, note: string) => {
      if (selectedReserve == null) return;
      const notes = [...(selectedReserve.deductionNotes ?? [])];
      while (notes.length <= index) notes.push('');
      notes[index] = note;
      await updateReserveById(selectedReserve.id, {
        ...selectedReserve,
        deductionNotes: notes,
      });
    },
    [selectedReserve, updateReserveById]
  );

  /** Single update when closing a deduction from ReserveDetailModal (saves note + marks deducted). */
  const handleReserveCloseDeductionWithNote = useCallback(
    async (index: number, note: string) => {
      if (selectedReserve == null || index !== selectedReserve.paidCount) return;
      const reserve = selectedReserve;
      const deductionNotes = [...(reserve.deductionNotes ?? [])];
      while (deductionNotes.length <= index) deductionNotes.push('');
      deductionNotes[index] = note;
      const deductionDates = [...(reserve.deductionDates ?? [])];
      deductionDates.push(new Date().toISOString().split('T')[0]);
      await updateReserveById(reserve.id, {
        ...reserve,
        paidCount: reserve.paidCount + 1,
        deductionDates,
        deductionNotes,
      });
    },
    [selectedReserve, updateReserveById]
  );

  /** Post payment toward the open installment from Overview (partial / full / overpay / new week). */
  const handleOverviewCloseInstallment = useCallback(
    async (note: string, paidDate: string, paymentAmount: number) => {
      if (overviewCloseInstallmentLoan == null) return;
      const result = buildPostInstallmentPayment(
        overviewCloseInstallmentLoan,
        paymentAmount,
        note,
        paidDate,
        user?.email ?? undefined
      );
      if (!result.ok) {
        window.alert(result.error);
        throw new Error(result.error);
      }
      if (!confirmSecondCloseInWeek(overviewCloseInstallmentLoan, result.loan, paidDate)) {
        throw new Error('Cancelled — no installment was closed.');
      }
      await updateLoanById(overviewCloseInstallmentLoan.id, result.loan);
      if (result.message) window.alert(result.message);
    },
    [overviewCloseInstallmentLoan, updateLoanById, user?.email]
  );

  /** Single update: save note and mark next deduction (avoids note being overwritten). */
  const handleImportClients = useCallback(
    async (batch: {
      toAdd: Omit<Client, 'id'>[];
      toUpdate: Client[];
      toDelete: Client[];
      toAddInsurance: Array<{ client: string; mc: string; dot: string }>;
    }) => {
      const errors: string[] = [];
      for (const client of batch.toUpdate) {
        await updateClientById(client.id, client);
      }
      for (const payload of batch.toAdd) {
        await addClient(payload);
      }
      for (const ins of batch.toAddInsurance) {
        const exists = clientInsurance.some(
          (ci) => normalizeClientName(ci.client) === normalizeClientName(ins.client)
        );
        if (!exists) {
          await addClientInsurance({
            client: ins.client.trim(),
            mc: ins.mc.trim(),
            dot: ins.dot.trim(),
            status: 'OK',
            expiration_date: null,
            last_cancellation_date: null,
          });
        }
      }
      for (const client of batch.toDelete) {
        try {
          await removeClient(client.id);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push(`${client.name}: ${msg}`);
        }
      }
      if (errors.length > 0) {
        throw new Error(
          `Some clients could not be deleted (worksheet entries may block removal):\n${errors.join('\n')}`
        );
      }
    },
    [addClient, updateClientById, removeClient, addClientInsurance, clientInsurance]
  );

  const handleAddClientInsurance = useCallback(
    async (payload: Parameters<typeof addClientInsurance>[0]) => {
      const added = await addClientInsurance(payload);
      const exists = clients.some(
        (c) => normalizeClientName(c.name) === normalizeClientName(payload.client)
      );
      if (!exists) {
        await addClient({
          name: payload.client.trim(),
          expenses: null,
          email: null,
          warning_note: null,
          is_new_client: false,
          started_date: null,
          new_client_reviewed: false,
          verification_days: 30,
          verification_always: false,
        });
      }
      return added;
    },
    [addClientInsurance, addClient, clients]
  );

  const openAddInsurance = useCallback((prefillName = '') => {
    setAddClientInsuranceInitialName(prefillName);
    setAddClientInsuranceOpen(true);
  }, []);

  const handleOverviewCloseDeduction = useCallback(
    async (note: string) => {
      if (overviewCloseDeductionReserve == null) return;
      const reserve = overviewCloseDeductionReserve;
      const index = reserve.paidCount;
      const deductionNotes = [...(reserve.deductionNotes ?? [])];
      while (deductionNotes.length <= index) deductionNotes.push('');
      deductionNotes[index] = note;
      const deductionDates = [...(reserve.deductionDates ?? [])];
      deductionDates.push(new Date().toISOString().split('T')[0]);
      await updateReserveById(reserve.id, {
        ...reserve,
        paidCount: reserve.paidCount + 1,
        deductionDates,
        deductionNotes,
      });
    },
    [overviewCloseDeductionReserve, updateReserveById]
  );

  // Wait for auth to be resolved before showing login or dashboard (avoids 401s and stuck state)
  if (authLoading) {
    return (
      <div className="min-h-screen w-full flex items-center justify-center text-muted2">
        <div className="text-center">
          <Spinner size={56} className="mb-3" />
          <p className="text-sm">Loading…</p>
        </div>
      </div>
    );
  }

  if (!session) {
    return <AuthPage />;
  }

  if (passwordRecovery) {
    return <SetPasswordPage />;
  }

  // Don't render dashboard until we have effectiveOwnerId (set after claimInvite / resolveEffectiveOwner)
  if (effectiveOwnerId == null) {
    return (
      <div className="min-h-screen w-full flex items-center justify-center text-muted2">
        <div className="text-center">
          <Spinner size={56} className="mb-3" />
          <p className="text-sm">Loading…</p>
        </div>
      </div>
    );
  }

  return (
    <MotusAutoCheckContext.Provider
      value={{
        userId: user?.id ?? '',
        data: motusAuto.data,
        loading: motusAuto.loading,
        error: motusAuto.error,
        reload: motusAuto.reload,
        onRefreshInsurance: () => void refetch(),
      }}
    >
        {uiV2 && (
          <V2Header
            title={pageLabel(page) ?? (page === 'admin' ? 'Super Admin' : 'OpsDesk')}
            subtitle={getWeekRange()}
            loading={loading && !configMissing}
            notifications={
              !notificationsHidden && page === 'admin' && showAdminNav ? (
                <AppNotifications
                  compact
                  loans={[]}
                  clientInsurance={[]}
                  aaaDeducted={fuelDeductions}
                  onOpenAaaPayments={() => setPage('aaaPayments')}
                  onDismissAaaDeducted={dismissFuelDeductions}
                />
              ) : !notificationsHidden ? (
                <AppNotifications
                  compact
                  loans={loans}
                  clientInsurance={clientInsurance}
                  clients={clients}
                  motusIssueCount={motusIssueCount}
                  motusLastRun={motusAuto.data.runs[0]?.started_at ?? null}
                  aaaNotReceived={aaaPayments.filter((p) => p.notReceivedAt && !p.notReceivedAckAt)}
                  onOpenAaaPayments={() => setPage('aaaPayments')}
                  onDismissAaaNotReceived={(ids) => void dismissAaaNotReceived(ids)}
                  aaaDeducted={fuelDeductions}
                  onDismissAaaDeducted={dismissFuelDeductions}
                  brokerLimitWarnings={brokerLimitWarnings}
                  onOpenBrokers={() => setPage('brokers')}
                  onOpenMotusAutoCheck={() => {
                    setMotusTab('auto');
                    setPage('motus');
                  }}
                />
              ) : null
            }
          />
        )}
      <Sidebar
        page={page}
        onPage={setPage}
        onSignOut={signOut}
        weekRange={getWeekRange()}
        showNotificationsToggle={showNotificationsToggle}
        notificationsHidden={notificationsHidden}
        onToggleNotificationsHidden={toggleNotificationsHidden}
        isOwner={isOwner}
        showAdmin={showAdminNav}
        memberAllowedPages={memberAllowedPages}
        badges={{
          aaaPayments: aaaPayments.filter((p) => p.notReceivedAt && !p.notReceivedAckAt).length + fuelDeductions.length,
          motus: motusAuto.data.suggestions.length,
        }}
        adminTab={adminTab}
        onAdminTab={showAdminNav ? setAdminTab : undefined}
        onReplayTour={() => setTutorialReplay((n) => n + 1)}
      />
      <OnboardingTutorial
        page={page}
        onNavigate={setPage}
        replayToken={tutorialReplay}
      />
      {/* Right-hand column: notifications banner stacked above the scrollable page content.
          Super Admin fills the viewport — skip banners so they don't push the layout down. */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        {!uiV2 && !notificationsHidden && page === 'admin' && showAdminNav && (
          <AppNotifications
            loans={[]}
            clientInsurance={[]}
            aaaDeducted={fuelDeductions}
            onOpenAaaPayments={() => setPage('aaaPayments')}
            onDismissAaaDeducted={dismissFuelDeductions}
          />
        )}
        {!uiV2 && !notificationsHidden && !(page === 'admin' && showAdminNav) && (
          <AppNotifications
            loans={loans}
            clientInsurance={clientInsurance}
            clients={clients}
            motusIssueCount={motusIssueCount}
            motusLastRun={motusAuto.data.runs[0]?.started_at ?? null}
            aaaNotReceived={aaaPayments.filter((p) => p.notReceivedAt && !p.notReceivedAckAt)}
            onOpenAaaPayments={() => setPage('aaaPayments')}
            onDismissAaaNotReceived={(ids) => void dismissAaaNotReceived(ids)}
            aaaDeducted={fuelDeductions}
            onDismissAaaDeducted={dismissFuelDeductions}
            brokerLimitWarnings={brokerLimitWarnings}
            onOpenBrokers={() => setPage('brokers')}
            onOpenMotusAutoCheck={() => {
              setMotusTab('auto');
              setPage('motus');
            }}
          />
        )}
        <main
          className={`main flex-1 min-h-0 px-5 ${
            page === 'admin' && showAdminNav
              ? 'overflow-hidden py-2 flex flex-col'
              : 'overflow-y-auto py-4'
          }`}
          data-tour="main-content"
          data-v2-page={uiV2 ? page : undefined}
        >
        {configMissing && (
          <div className="mb-3 py-2 px-3 rounded-lg text-xs flex items-center justify-between gap-2 bg-alert-warn border border-red/30 text-alert-warn-fg">
            <span>
              Configure Supabase: set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env (see
              .env.example).
            </span>
          </div>
        )}
        {error && (
          <div className="mb-3 py-2 px-3 rounded-lg text-xs flex items-center justify-between gap-2 bg-tag-overdue border border-red/30 text-tag-overdue-fg">
            <span>Failed to load data: {error}</span>
            <button
              type="button"
              onClick={() => refetch()}
              className="py-1 px-2 rounded border border-red/30 hover:bg-red/10"
            >
              Retry
            </button>
          </div>
        )}
        {loading && !configMissing && !uiV2 && (
          <div className="mb-3 py-2 px-3 rounded-lg text-xs bg-alert-info border border-accent/25 text-alert-info-fg">
            Loading…
          </div>
        )}

        <CompanySuspendedBanner />
        {!uiV2 && user && <NewVersionPopup key={user.id} userId={user.id} />}
        {isOwner && userRole === 'team_admin' && (
          <TeamAdminWelcome onGoToUsers={() => setPage('users')} />
        )}

        {page === 'overview' && uiV2 && (
          <OverviewV2
            loans={loans}
            clients={clients}
            reserves={reserves}
            clientInsurance={clientInsurance}
            insuranceVerification={insuranceVerification}
            addAaaPayment={addAaaPayment}
            aaaDues={aaaDues}
            addAaaDue={addAaaDue}
            postAaaDeduction={postAaaDeduction}
            onDeleteAaaDue={isOwner ? removeAaaDue : undefined}
            onUpdateClientInsurance={updateClientInsuranceById}
            onOpenCloseInstallment={setOverviewCloseInstallmentLoanId}
            onOpenCloseDeduction={setOverviewCloseDeductionReserveId}
            onOpenClient={setProfileName}
          />
        )}
        {page === 'overview' && !uiV2 && (
          <OverviewPage
            loans={loans}
            reserves={reserves}
            clientInsurance={clientInsurance}
            insuranceVerification={insuranceVerification}
            addAaaPayment={addAaaPayment}
            aaaDues={aaaDues}
            addAaaDue={addAaaDue}
            postAaaDeduction={postAaaDeduction}
            onDeleteAaaDue={isOwner ? removeAaaDue : undefined}
            onUpdateClientInsurance={updateClientInsuranceById}
            onOpenCloseInstallment={setOverviewCloseInstallmentLoanId}
            onOpenCloseDeduction={setOverviewCloseDeductionReserveId}
            onOpenClient={setProfileName}
          />
        )}
        {page === 'loans' &&
          (showMemberEmptyWorkspace ? (
            <EmptyWorkspace onAction={() => setAddLoanOpen(true)} />
          ) : (
            <LoansPage
              loans={loans}
              effectiveOwnerId={effectiveOwnerId}
              markLoanPaid={markLoanPaid}
              removeLoan={removeLoan}
              onOpenDetail={setLoanDetailId}
              onAddLoan={() => setAddLoanOpen(true)}
            />
          ))}
        {page === 'reserves' && (
          <ReservesPage
            reserves={reserves}
            clients={clients}
            markReservePaid={markReservePaid}
            removeReserve={removeReserve}
            onOpenDetail={setReserveDetailId}
            onAddReserve={() => setAddReserveOpen(true)}
          />
        )}
        {page === 'closed' && (
          <ClosedPage
            loans={loans}
            reserves={reserves}
            aaaPayments={aaaPayments}
            addAaaPayment={addAaaPayment}
            clientInsurance={clientInsurance}
            onOpenLoan={setLoanDetailId}
            onOpenReserve={setReserveDetailId}
            onEditAaaPayment={setEditAaaPaymentId}
            onDeleteAaaPayment={isOwner ? removeAaaPayment : undefined}
          />
        )}
        {page === 'aaaPayments' && (
          <AaaPaymentsPage
            aaaPayments={aaaPayments}
            addAaaPayment={addAaaPayment}
            clientInsurance={clientInsurance}
            onEditPayment={setEditAaaPaymentId}
            onDeletePayment={isOwner ? removeAaaPayment : undefined}
            onDismissNotReceived={(ids) => void dismissAaaNotReceived(ids)}
            onSetFundsSent={setAaaPaymentFundsSent}
          />
        )}
        {page === 'motus' && (
          <MotusInsurancePage
            tab={motusTab}
            onTabChange={setMotusTab}
            clientInsurance={clientInsurance}
            onUpdateCancellation={updateClientInsuranceCancellationById}
            onUpdateInsurance={updateClientInsuranceById}
          />
        )}
        {page === 'upload' && <UploadPage />}
        {page === 'download' && <DownloadPage />}
        {page === 'analysis' && <ClientAnalysisPage
            onOpenClient={(name) => {
              setProfileWindowed(true);
              setProfileName(name);
            }}
          />}
        {page === 'concentration' && <BrokerConcentrationPage />}
        {page === 'brokerGrowth' && <BrokerGrowthPage />}
        {page === 'clientReserves' && <ClientReservesPage />}
        {page === 'aging' && <AgingPage />}
        {page === 'agingInvoices' && <AgingInvoicesPage />}
        {page === 'brokerRisk' && <BrokerRiskPage />}
        {page === 'brokerCredit' && <BrokerCreditPage />}
        {page === 'brokers' && <BrokersPage />}
        {page === 'dailySummary' && <DailySummaryPage />}
        {page === 'batches' && <BatchesPage />}
        {page === 'clientInsurance' && (
          <ClientInsurancePage
            clientInsurance={clientInsurance}
            effectiveOwnerId={effectiveOwnerId}
            clients={clients}
            insuranceVerification={insuranceVerification}
            updateInsuranceVerification={updateInsuranceVerification}
            onAddInsurance={() => openAddInsurance()}
            onAddInsuranceForClient={openAddInsurance}
            onViewInsurance={setClientInsuranceDetailId}
          />
        )}
        {page === 'api' && user && (
          <ApiMonitoringPage
            userId={user.id}
            effectiveOwnerId={effectiveOwnerId}
            clientInsurance={clientInsurance}
            onRefreshInsurance={() => void refetch()}
          />
        )}
        {page === 'worksheet' && user && (
          <WorksheetPage
            worksheetEntries={worksheetEntries}
            clients={worksheetClients}
            clientInsurance={worksheetClientInsurance}
            currentUserId={user.id}
            addWorksheetEntry={addWorksheetEntry}
            removeWorksheetEntry={removeWorksheetEntry}
            onEditEntry={setWorksheetEntryId}
          />
        )}
        {page === 'clients' && (
          <ClientsPage
            clients={clients}
            loans={loans}
            reserves={reserves}
            aaaDues={aaaDues}
            clientInsurance={clientInsurance}
            effectiveOwnerId={effectiveOwnerId}
            isAccountAdmin={isOwner}
            onAddClient={() => setAddClientOpen(true)}
            onImportClients={() => setImportClientsOpen(true)}
            onViewClient={(id) => setProfileName(clients.find((c) => c.id === id)?.name ?? null)}
            onEditClient={setEditClientId}
            onDeleteClient={removeClient}
          />
        )}
        {page === 'userActivity' && isOwner && effectiveOwnerId && (
          <UserActivityPage
            worksheetEntries={worksheetEntries}
            clients={clients}
            clientInsurance={clientInsurance}
            ownerId={effectiveOwnerId}
            clearWorksheetActivityInRange={clearWorksheetActivityInRange}
          />
        )}
        {page === 'admin' && showAdminNav && (
          <div className="flex-1 min-h-0">
            <SuperAdminDashboard
              tab={adminTab}
              clientInsurance={clientInsurance}
              onUpdateCancellation={updateClientInsuranceCancellationById}
            />
          </div>
        )}
        {page === 'users' && <UsersPage />}
        </main>
      </div>

      <LoanDetailModal
        loan={selectedLoan}
        open={loanDetailId != null}
        onClose={() => setLoanDetailId(null)}
        onMarkPaid={handleLoanMarkPaid}
        onReverse={handleLoanReverse}
        onDelete={handleLoanDelete}
        onToggleHidden={handleLoanToggleHidden}
        isAccountAdmin={isOwner}
        runIfAccountAdmin={runIfAccountAdmin}
        onCloseLoan={handleCloseLoan}
        onUpdateInstallmentNote={handleLoanUpdateInstallmentNote}
        onCloseInstallmentWithNote={handleLoanCloseInstallmentWithNote}
        onUpdatePaymentDate={handleLoanUpdatePaymentDate}
        onUpdateDeductionDay={handleLoanUpdateDeductionDay}
        onEditLoan={(updated) => updateLoanById(updated.id, updated)}
      />
      <ReserveDetailModal
        reserve={selectedReserve}
        open={reserveDetailId != null}
        onClose={() => setReserveDetailId(null)}
        onMarkDeducted={handleReserveMarkDeducted}
        onReverse={handleReserveReverse}
        onDelete={handleReserveDelete}
        isAccountAdmin={isOwner}
        runIfAccountAdmin={runIfAccountAdmin}
        onCloseReserve={handleCloseReserve}
        onUpdateDeductionNote={handleReserveUpdateDeductionNote}
        onCloseDeductionWithNote={handleReserveCloseDeductionWithNote}
      />
      {page === 'overview' && (
        <>
          <CloseInstallmentModal
            loan={overviewCloseInstallmentLoan}
            open={overviewCloseInstallmentLoanId != null}
            onClose={() => setOverviewCloseInstallmentLoanId(null)}
            onCloseInstallment={handleOverviewCloseInstallment}
          />
          <CloseDeductionModal
            reserve={overviewCloseDeductionReserve}
            open={overviewCloseDeductionReserveId != null}
            onClose={() => setOverviewCloseDeductionReserveId(null)}
            onCloseDeduction={handleOverviewCloseDeduction}
          />
        </>
      )}
      <AddLoanModal
        open={addLoanOpen}
        onClose={() => setAddLoanOpen(false)}
        onAdd={addLoan}
        clientNames={pickableClients}
      />
      <AddReserveModal
        open={addReserveOpen}
        onClose={() => setAddReserveOpen(false)}
        onAdd={addReserve}
        clientNames={pickableClients}
      />
      <ImportClientsModal
        open={importClientsOpen}
        onClose={() => setImportClientsOpen(false)}
        clients={clients}
        clientInsurance={clientInsurance}
        onImport={handleImportClients}
      />
      <AddClientInsuranceModal
        open={addClientInsuranceOpen}
        initialClientName={addClientInsuranceInitialName}
        registryClients={clients}
        onClose={() => {
          setAddClientInsuranceOpen(false);
          setAddClientInsuranceInitialName('');
        }}
        onAdd={handleAddClientInsurance}
      />
      <ClientInsuranceDetailModal
        clientInsurance={selectedClientInsurance}
        open={clientInsuranceDetailId != null}
        onClose={() => setClientInsuranceDetailId(null)}
        onSave={updateClientInsuranceById}
        onEdit={(id) => {
          setClientInsuranceDetailId(null);
          setEditClientInsuranceId(id);
        }}
        onDelete={
          isOwner
            ? async (id) => {
                await removeClientInsurance(id);
                setClientInsuranceDetailId(null);
              }
            : undefined
        }
      />
      <EditClientInsuranceModal
        clientInsurance={editingClientInsurance}
        open={editClientInsuranceId != null}
        onClose={() => setEditClientInsuranceId(null)}
        onSave={async (id, record) => {
          const updated = await updateClientInsuranceById(id, record);
          setEditClientInsuranceId(null);
          return updated;
        }}
      />
      <EditAaaPaymentModal
        payment={editingAaaPayment}
        open={editAaaPaymentId != null}
        onClose={() => setEditAaaPaymentId(null)}
        clientInsurance={clientInsurance}
        onSave={async (id, record) => {
          const updated = await updateAaaPaymentById(id, record);
          setEditAaaPaymentId(null);
          return updated;
        }}
      />
      <AddClientModal
        open={addClientOpen}
        onClose={() => setAddClientOpen(false)}
        onAdd={addClient}
      />
      {profileName != null && (
        <ClientProfile
          name={profileName}
          clients={clients}
          loans={loans}
          reserves={reserves}
          aaaDues={aaaDues}
          clientInsurance={clientInsurance}
          onClose={closeProfile}
          windowed={profileWindowed}
          onEdit={(id) => {
            closeProfile();
            setEditClientId(id);
          }}
          onDetails={setClientDetailId}
        />
      )}
      <ClientDetailModal
        open={clientDetailId != null}
        client={selectedClient}
        onClose={() => setClientDetailId(null)}
        onEdit={() => {
          if (clientDetailId != null) {
            setEditClientId(clientDetailId);
            setClientDetailId(null);
          }
        }}
        onSave={updateClientById}
      />
      <EditClientModal
        open={editClientId != null}
        client={editingClient}
        onClose={() => setEditClientId(null)}
        onSave={updateClientById}
      />
      <WorksheetEntryModal
        open={worksheetEntryId != null}
        entry={editingWorksheetEntry}
        clients={worksheetClients}
        clientInsurance={worksheetClientInsurance}
        onClose={() => setWorksheetEntryId(null)}
        onSave={async (payload) => {
          if ('id' in payload && typeof payload.id === 'number') {
            await updateWorksheetEntryById(payload.id, payload);
          }
        }}
      />
    </MotusAutoCheckContext.Provider>
  );
}
