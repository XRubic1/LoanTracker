/**
 * The points behind the client risk score, editable by the user. Defaults are the original values; overrides are
 * kept in this browser (localStorage). Pure reads for riskScore(); a small store + hook for the UI.
 */
import { useSyncExternalStore } from 'react';

export interface RiskWeightDef {
  key: string;
  label: string;
  hint?: string;
  def: number;
  group: 'Insurance & safety' | 'Money owed' | 'Activity' | 'Client status' | 'Levels';
}

export const RISK_WEIGHT_DEFS = [
  { key: 'insuranceUrgent', label: 'Insurance cancelled or cancels within a week', def: 35, group: 'Insurance & safety' },
  { key: 'noInsurance', label: 'No active insurance (inactive / out)', def: 100, group: 'Insurance & safety' },
  { key: 'insuranceSoon', label: 'Insurance cancellation coming (later)', def: 20, group: 'Insurance & safety' },
  { key: 'fatalAccident', label: 'Fatal accident in the last 6 months', def: 40, group: 'Insurance & safety' },
  { key: 'loanPastDue', label: 'Loan past due', def: 30, group: 'Money owed' },
  { key: 'owesLoan', label: 'Owes us on a loan (not past due)', def: 10, group: 'Money owed' },
  { key: 'owesWhileQuiet', label: 'Owes us (loan or fuel) and sends no batches for 14+ days', def: 50, group: 'Money owed' },
  { key: 'fuelOpen', label: 'Fuel / AAA payment open', def: 10, group: 'Money owed' },
  { key: 'aging60', label: 'Invoices over 60 days', def: 15, group: 'Money owed' },
  { key: 'aging45', label: 'Invoices over 45 days', def: 5, group: 'Money owed' },
  { key: 'batchesQuietLong', label: 'No batch for 14+ days', def: 60, group: 'Activity' },
  { key: 'batchesQuiet', label: 'No batch for a while (under 14 days)', def: 40, group: 'Activity' },
  { key: 'salesDownBig', label: 'Sales down 60% or more', def: 60, group: 'Activity' },
  { key: 'salesDown', label: 'Sales falling', def: 20, group: 'Activity' },
  { key: 'salesUpBig', label: 'Sales up 40% or more (good sign)', def: -20, group: 'Activity' },
  { key: 'salesUp', label: 'Sales up 20% or more (good sign)', def: -10, group: 'Activity' },
  { key: 'warningNote', label: 'Warning note on the client', def: 5, group: 'Client status' },
  { key: 'needsReview', label: 'New client needs review', def: 0, group: 'Client status' },
  { key: 'newClient', label: 'New client in verification period', def: 20, group: 'Client status' },
  { key: 'alwaysVerified', label: 'Always-verified client', def: 10, group: 'Client status' },
  { key: 'mediumAt', label: 'Medium risk starts at', hint: 'score', def: 20, group: 'Levels' },
  { key: 'highAt', label: 'High risk starts at', hint: 'score', def: 50, group: 'Levels' },
] as const satisfies readonly RiskWeightDef[];

export type RiskWeightKey = (typeof RISK_WEIGHT_DEFS)[number]['key'];
export type RiskWeights = Record<RiskWeightKey, number>;

export const RISK_WEIGHTS_STORAGE_KEY = 'loan-tracker-client-risk-weights';

export const DEFAULT_RISK_WEIGHTS: RiskWeights = Object.fromEntries(RISK_WEIGHT_DEFS.map((d) => [d.key, d.def])) as RiskWeights;

const listeners = new Set<() => void>();

function load(): RiskWeights {
  const out = { ...DEFAULT_RISK_WEIGHTS };
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(RISK_WEIGHTS_STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Record<string, unknown>;
      for (const d of RISK_WEIGHT_DEFS) {
        const v = saved[d.key];
        if (typeof v === 'number' && Number.isFinite(v)) out[d.key] = v;
      }
    }
  } catch {
    /* ignore corrupt or unavailable storage */
  }
  return out;
}

let current: RiskWeights = load();

export const getRiskWeights = (): RiskWeights => current;

function commit(next: RiskWeights) {
  current = next;
  try {
    const changed = Object.fromEntries(RISK_WEIGHT_DEFS.filter((d) => next[d.key] !== d.def).map((d) => [d.key, next[d.key]]));
    if (Object.keys(changed).length === 0) localStorage.removeItem(RISK_WEIGHTS_STORAGE_KEY);
    else localStorage.setItem(RISK_WEIGHTS_STORAGE_KEY, JSON.stringify(changed));
  } catch {
    /* ignore storage failures */
  }
  listeners.forEach((l) => l());
}

/** Saves the given weights (numbers clamped to -100..100; thresholds 0..100). */
export function saveRiskWeights(next: RiskWeights): void {
  const clean = { ...DEFAULT_RISK_WEIGHTS };
  for (const d of RISK_WEIGHT_DEFS) {
    const v = Math.round(Number(next[d.key]));
    clean[d.key] = Number.isFinite(v) ? Math.max(d.key.endsWith('At') ? 0 : -100, Math.min(100, v)) : d.def;
  }
  commit(clean);
}

export const resetRiskWeights = (): void => commit({ ...DEFAULT_RISK_WEIGHTS });

/** Re-renders the caller whenever the risk points change. */
export function useRiskWeights(): RiskWeights {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => DEFAULT_RISK_WEIGHTS
  );
}
