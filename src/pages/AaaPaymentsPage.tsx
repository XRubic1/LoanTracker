import { Section } from '@/components/Section';
import { AaaFuelDaySection } from '@/components/AaaFuelDaySection';
import { AaaPaymentForm } from '@/components/AaaPaymentForm';
import { AaaPaymentsHistorySection } from '@/components/AaaPaymentsHistorySection';
import type { UseDataResult } from '@/hooks/useData';

interface AaaPaymentsPageProps
  extends Pick<UseDataResult, 'aaaPayments' | 'addAaaPayment' | 'clientInsurance'> {
  onEditPayment: (id: number) => void;
  onDeletePayment?: (id: number) => Promise<void>;
  onDismissNotReceived?: (ids: number[]) => void;
  onSetFundsSent: (id: number, sent: boolean) => Promise<void>;
}

export function AaaPaymentsPage({
  aaaPayments,
  addAaaPayment,
  clientInsurance,
  onEditPayment,
  onDeletePayment,
  onDismissNotReceived,
  onSetFundsSent,
}: AaaPaymentsPageProps) {
  return (
    <>
      <div className="page-header">
        <h1 className="page-title">AAA Payments</h1>
      </div>

      <div className="mb-3">
        <AaaFuelDaySection payments={aaaPayments} onSetFundsSent={onSetFundsSent} />
      </div>

      <div className="mb-3">
        <Section title="Record payment">
          <AaaPaymentForm
            clientInsurance={clientInsurance}
            onSubmit={async (payload) => {
              await addAaaPayment(payload);
            }}
          />
        </Section>
      </div>

      <AaaPaymentsHistorySection
        payments={aaaPayments}
        onEdit={onEditPayment}
        onDelete={onDeletePayment}
        onDismissNotReceived={onDismissNotReceived}
      />
    </>
  );
}
