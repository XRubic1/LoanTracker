import { useCallback, useState } from 'react';
import type { AaaPayment } from '@/types';

/** Mega Fuel deductions someone else posted that are neither dismissed nor ticked as sent. Pass no owner for every team. */
export function newFuelDeductions(payments: AaaPayment[], userId: string | null | undefined, ownerId?: string | null): AaaPayment[] {
  if (!userId) return [];
  return payments.filter(
    (p) => p.payee === 'AAA Mega Fuel' && (!ownerId || p.owner_id === ownerId) && p.createdBy && p.createdBy !== userId && !p.deductedAckAt && !p.fundsSentAt
  );
}

const KEY = 'aaa-deducted-dismissed';

function readDismissed(): number[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.map(Number) : [];
  } catch {
    return [];
  }
}

/**
 * The super admin's own dismissals of other teams' alerts. Kept in this browser, so the team that owns the
 * deduction still sees its alert.
 */
export function useLocalDismissed(): [Set<number>, (ids: number[]) => void] {
  const [ids, setIds] = useState(() => new Set(readDismissed()));
  const dismiss = useCallback((more: number[]) => {
    const next = [...new Set([...readDismissed(), ...more])].slice(-500);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
    setIds(new Set(next));
  }, []);
  return [ids, dismiss];
}
